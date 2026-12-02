import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'

export type RpcMessage = { jsonrpc: string; id?: string | number; method?: string; params?: any; result?: any; error?: { code: number; message: string; data?: unknown } }
export type Launch = { command: string; args: string[]; cwd: string; env?: NodeJS.ProcessEnv }
type Pending = { resolve: (value: any) => void; reject: (error: Error) => void; timer?: ReturnType<typeof setTimeout> }

/** A dedicated stdio JSON-RPC connection. It never starts a shell or retries a prompt. */
export class AcpConnection {
  private child: ChildProcessWithoutNullStreams
  private decoder = new StringDecoder('utf8')
  private buffer = ''
  private nextId = 0
  private pending = new Map<number, Pending>()
  private closed = false
  private closing = false
  private stderr = ''
  private incoming = new Map<string | number, AbortController>()
  private exit: Promise<void>
  onNotification: (method: string, params: any) => void = () => {}
  onRequest: (method: string, params: any, signal: AbortSignal) => Promise<any> = async (method) => { throw new Error(`不支持的 ACP 请求：${method}`) }
  onClose: (error: Error) => void = () => {}

  constructor(launch: Launch) {
    this.child = spawn(launch.command, launch.args, { cwd: launch.cwd, env: launch.env ?? process.env, stdio: 'pipe', shell: false, detached: process.platform !== 'win32', windowsHide: true })
    this.exit = new Promise((resolve) => this.child.once('close', () => resolve()))
    this.child.stdout.on('data', (data: Buffer) => this.consume(this.decoder.write(data)))
    this.child.stdout.on('end', () => {
      this.consume(this.decoder.end())
      if (this.buffer.trim()) this.fail(new Error('Doubao ACP 输出了不完整的消息。'))
      else this.fail(new Error(this.stderr.trim() || 'Doubao ACP 连接已结束。'))
    })
    this.child.stderr.on('data', (data: Buffer) => { this.stderr = (this.stderr + data.toString('utf8')).slice(-4096) })
    this.child.stdin.on('error', (error) => this.fail(error))
    this.child.on('error', (error) => this.fail(new Error(`无法启动 Doubao：${error.message}`)))
    this.child.on('close', (code, signal) => this.fail(new Error(this.stderr.trim() || `Doubao 已退出（${signal ?? code ?? '未知'}）。`)))
  }

  get isClosed(): boolean { return this.closed }

  call(method: string, params: any, timeoutMs = 30_000): Promise<any> {
    if (this.closed) return Promise.reject(new Error('Doubao ACP 连接已关闭。'))
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      const pending: Pending = { resolve, reject }
      if (timeoutMs > 0) pending.timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`${method} 等待超时；请求不会自动重发。`))
      }, timeoutMs)
      this.pending.set(id, pending)
      try { this.write({ jsonrpc: '2.0', id, method, params }) }
      catch (error) { this.pending.delete(id); clearTimeout(pending.timer); reject(error) }
    })
  }

  notify(method: string, params: any): void { this.write({ jsonrpc: '2.0', method, params }) }

  private write(message: RpcMessage): void {
    if (this.closed) throw new Error('Doubao ACP 连接已关闭。')
    this.child.stdin.write(JSON.stringify(message) + '\n')
  }

  private consume(text: string): void {
    if (this.closed) return
    this.buffer += text
    if (Buffer.byteLength(this.buffer) > 8 * 1024 * 1024) { this.fail(new Error('ACP 消息超出 8 MiB 限制。')); return }
    for (let newline = this.buffer.indexOf('\n'); newline >= 0; newline = this.buffer.indexOf('\n')) {
      const line = this.buffer.slice(0, newline).trim()
      this.buffer = this.buffer.slice(newline + 1)
      if (!line) continue
      let message: RpcMessage
      try { message = JSON.parse(line) }
      catch { this.fail(new Error('Doubao stdout 包含非 JSON-RPC 输出。请使用 ACP 启动命令。')); return }
      if (message?.jsonrpc !== '2.0') { this.fail(new Error('ACP 消息缺少 JSON-RPC 2.0 标记。')); return }
      if (message.method) {
        if (message.id !== undefined) void this.receiveRequest(message)
        else {
          if (message.method === '$/cancel_request') this.incoming.get(message.params?.requestId)?.abort()
          try { this.onNotification(message.method, message.params) }
          catch (error) { this.fail(error instanceof Error ? error : new Error(String(error))) }
        }
      } else if (typeof message.id === 'number') {
        const pending = this.pending.get(message.id)
        if (!pending) continue
        this.pending.delete(message.id)
        clearTimeout(pending.timer)
        if (message.error) pending.reject(Object.assign(new Error(message.error.message), { code: message.error.code }))
        else pending.resolve(message.result)
      }
    }
  }

  private async receiveRequest(message: RpcMessage): Promise<void> {
    const id = message.id!
    if (this.incoming.has(id)) { this.fail(new Error('ACP 请求 ID 重复。')); return }
    const controller = new AbortController()
    this.incoming.set(id, controller)
    try {
      const result = await this.onRequest(message.method!, message.params, controller.signal)
      if (!this.closed) this.write({ jsonrpc: '2.0', id, result })
    } catch (error) {
      if (!this.closed) this.write({ jsonrpc: '2.0', id, error: { code: -32603, message: error instanceof Error ? error.message : String(error) } })
    } finally { this.incoming.delete(id) }
  }

  private fail(error: Error): void {
    if (this.closed) return
    this.closed = true
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error) }
    this.pending.clear()
    for (const controller of this.incoming.values()) controller.abort()
    this.incoming.clear()
    if (!this.closing) this.onClose(error)
  }

  async close(): Promise<void> {
    this.closing = true
    this.fail(new Error('Doubao ACP 连接已关闭。'))
    this.child.stdin.end()
    this.signal('SIGTERM')
    let timer: ReturnType<typeof setTimeout> | undefined
    const closed = await Promise.race([this.exit.then(() => true), new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), 1500) })])
    clearTimeout(timer)
    // The process-group leader may have exited while descendants still hold the pipes.
    // Escalate for the owned group based on pipe closure, not the leader's exitCode.
    this.signal('SIGKILL')
    if (!closed) {
      const confirmed = await Promise.race([this.exit.then(() => true), new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), 1500) })])
      clearTimeout(timer)
      if (!confirmed) {
        this.child.stdout.destroy(); this.child.stderr.destroy(); this.child.stdin.destroy()
        throw new Error('Doubao 进程清理未在限定时间内完成。')
      }
    }
  }

  private signal(signal: NodeJS.Signals): void {
    try {
      if (process.platform !== 'win32' && this.child.pid) process.kill(-this.child.pid, signal)
      else this.child.kill(signal)
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
  }
}

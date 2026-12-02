import { randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { AcpConnection, type Launch } from './acp'
import type { Approval, ConfigOption, Message, Session } from './protocol'
import { resolveDoubao } from './runtime'

type Storage = { get(key: string): Promise<unknown>; set(key: string, value: any): Promise<unknown>; delete(key: string): Promise<unknown> }
type Entry = {
  state: Session
  connection?: AcpConnection
  connecting?: Promise<void>
  configuring: boolean
  loading: boolean
  replay: Message[]
  prompt?: Promise<void>
  stopping: boolean
  answers: Map<string, { approval: Approval; resolve: (value: any) => void }>
  publishTimer?: ReturnType<typeof setTimeout>
  saveTimer?: ReturnType<typeof setTimeout>
  disconnecting?: Promise<void>
  stoppingTask?: Promise<void>
}
type Dependencies = {
  storage: Storage
  command: () => Promise<string>
  publish: (session: Session) => void
  launch?: (command: string, cwd: string) => Promise<Launch>
}
const HISTORY = 'doubao.history.v1'
const KEY = 'doubao.session.v1.'
const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error)
const busy = (session: Session): boolean => ['connecting', 'working', 'waiting', 'stopping'].includes(session.status)
function bounded(text: string, bytes = 12_000): string {
  if (Buffer.byteLength(text) <= bytes) return text
  const notice = '…较早内容已折叠，完整记录可从 Doubao 会话中读取。\n'
  let start = text.length - Math.floor(bytes / 4)
  if (start > 0 && /[\uDC00-\uDFFF]/.test(text[start])) start++
  return notice + text.slice(start)
}
function configOptions(value: unknown): ConfigOption[] {
  if (!Array.isArray(value)) return []
  return value.filter((x) => x && x.type === 'select' && typeof x.id === 'string' && typeof x.currentValue === 'string')
    .slice(0, 12).map((x) => ({ id: x.id, name: String(x.name || x.id), category: x.category, currentValue: x.currentValue,
      options: (Array.isArray(x.options) ? x.options : []).flatMap((option: any) => Array.isArray(option.options) ? option.options : [option])
        .filter((option: any) => typeof option.value === 'string').slice(0, 200).map((option: any) => ({ value: option.value, name: String(option.name || option.value) })) }))
}
function newState(cwd: string): Session {
  return { id: randomUUID(), cwd, title: '新对话', status: 'connecting', messages: [], approvals: [], configOptions: [], modes: [], mode: 'default', updatedAt: Date.now() }
}

/** Owns only plugin-created conversations. Provider IDs are persisted separately from UI IDs. */
export class Sessions {
  private entries = new Map<string, Entry>()
  private initialized?: Promise<void>
  private saveQueue: Promise<void> = Promise.resolve()
  private disposed = false

  constructor(private deps: Dependencies) {}

  private initialize(): Promise<void> {
    return this.initialized ??= (async () => {
      const history = await this.deps.storage.get(HISTORY)
      if (!Array.isArray(history)) return
      for (const id of history.slice(0, 30)) {
        if (typeof id !== 'string') continue
        const value = await this.deps.storage.get(KEY + id) as Session | null
        if (!value || value.id !== id || typeof value.cwd !== 'string' || !Array.isArray(value.messages)) continue
        const state: Session = { ...value, status: 'stopped', approvals: [], error: undefined }
        if (busy(value)) state.messages.push({ id: randomUUID(), role: 'notice', text: '上次连接已中断。恢复后先确认最后一步是否完成，再继续。' })
        this.entries.set(id, this.entry(state))
      }
    })()
  }

  private entry(state: Session): Entry {
    return { state, configuring: false, loading: false, replay: [], answers: new Map(), stopping: false }
  }

  async list(): Promise<Session[]> {
    await this.initialize()
    return [...this.entries.values()].sort((a, b) => b.state.updatedAt - a.state.updatedAt).map((entry) => this.snapshot(entry))
  }

  private require(id: string): Entry {
    if (this.disposed) throw new Error('Doubao 插件已停止。')
    const entry = this.entries.get(id)
    if (!entry) throw new Error('未找到这段对话，请重新选择。')
    return entry
  }

  private snapshot(entry: Entry): Session {
    const messages = entry.state.messages.slice(-50).map((message) => ({ ...message, text: bounded(message.text) }))
    while (messages.length > 1 && Buffer.byteLength(JSON.stringify(messages)) > 100_000) messages.shift()
    return JSON.parse(JSON.stringify({ ...entry.state, messages }))
  }

  private publish(entry: Entry): void {
    clearTimeout(entry.publishTimer)
    entry.publishTimer = undefined
    entry.state.updatedAt = Math.max(Date.now(), entry.state.updatedAt + 1)
    this.deps.publish(this.snapshot(entry))
  }

  private changed(entry: Entry, immediately = true): void {
    if (this.disposed) return
    entry.state.messages = this.snapshot(entry).messages
    if (immediately) this.publish(entry)
    else entry.publishTimer ??= setTimeout(() => this.publish(entry), 250)
    if (!entry.saveTimer) entry.saveTimer = setTimeout(() => {
      entry.saveTimer = undefined
      void this.persist(entry).catch((error) => {
        entry.state.error = `对话记录保存失败：${errorText(error)}`
        this.publish(entry)
      })
    }, 1000)
  }

  private persist(entry: Entry): Promise<void> {
    clearTimeout(entry.saveTimer)
    entry.saveTimer = undefined
    const snapshot = this.snapshot(entry)
    const task = this.saveQueue.catch(() => {}).then(async () => {
      await this.deps.storage.set(KEY + snapshot.id, snapshot)
      const ids = [...this.entries.values()].sort((a, b) => b.state.updatedAt - a.state.updatedAt).map((e) => e.state.id)
      // Never evict a conversation with a live process.
      const kept = ids.filter((id, index) => index < 30 || Boolean(this.entries.get(id)?.connection))
      await this.deps.storage.set(HISTORY, kept)
      for (const id of ids.filter((id) => !kept.includes(id))) {
        await this.deps.storage.delete(KEY + id)
        this.entries.delete(id)
      }
    })
    this.saveQueue = task
    return task
  }

  async open(cwd: string, id?: string, signal?: AbortSignal): Promise<Session> {
    await this.initialize()
    if (this.disposed) throw new Error('Doubao 插件已停止。')
    let entry: Entry
    if (id) {
      entry = this.require(id)
      if (entry.state.cwd !== cwd) throw new Error('恢复必须使用这段对话原来的工作目录。')
    } else {
      if (!isAbsolute(cwd) || /^(?:\\\\wsl|\/\/wsl)/i.test(cwd)) throw new Error('请选择本机工作目录的绝对路径。')
      const directory = await realpath(cwd)
      if (!(await stat(directory)).isDirectory()) throw new Error('工作目录不是文件夹。')
      entry = this.entry(newState(directory))
      this.entries.set(entry.state.id, entry)
    }
    const onAbort = () => {
      void this.disconnect(entry.state.id).catch((error) => {
        entry.state.error = `连接取消后的清理失败：${errorText(error)}`
        if (!this.disposed) this.publish(entry)
      })
    }
    if (signal?.aborted) throw new Error('连接已取消。')
    signal?.addEventListener('abort', onAbort, { once: true })
    try { await this.connect(entry); await this.persist(entry); return this.snapshot(entry) }
    catch (error) { this.failure(entry, error); throw error }
    finally { signal?.removeEventListener('abort', onAbort) }
  }

  private connect(entry: Entry): Promise<void> {
    if (entry.disconnecting || entry.stoppingTask || entry.state.status === 'stopping') return Promise.reject(new Error('请等待当前连接停止后再恢复。'))
    if (entry.connection && !entry.connection.isClosed && !entry.connecting) return Promise.resolve()
    return entry.connecting ??= this.start(entry).finally(() => { entry.connecting = undefined })
  }

  private async start(entry: Entry): Promise<void> {
    entry.state.status = 'connecting'
    entry.state.error = undefined
    entry.stopping = false
    this.changed(entry)
    const launch = await (this.deps.launch ?? resolveDoubao)(await this.deps.command(), entry.state.cwd)
    if (this.disposed || entry.stopping) throw new Error('连接已取消。')
    const peer = new AcpConnection(launch)
    entry.connection = peer
    peer.onNotification = (method, params) => {
      if (entry.connection === peer && method === 'session/update') this.notification(entry, params)
    }
    peer.onRequest = async (method, params, signal) => this.request(entry, method, params, signal)
    peer.onClose = (error) => {
      if (entry.connection !== peer) return
      entry.connection = undefined
      this.clearAnswers(entry)
      this.failure(entry, error)
      void peer.close().catch(() => {})
    }
    try {
      const info = await peer.call('initialize', { protocolVersion: 1, clientInfo: { name: 'Orca Doubao', version: '0.1.0' }, clientCapabilities: { elicitation: { form: {} } } }, 60_000)
      if (info.protocolVersion !== 1) throw new Error('Doubao 未协商 ACP v1。请更新 CLI。')
      if (entry.state.nativeId && info.agentCapabilities?.loadSession !== true) throw new Error('当前 CLI 不支持恢复这段会话。')
      entry.loading = Boolean(entry.state.nativeId)
      entry.replay = []
      const response = await peer.call(entry.loading ? 'session/load' : 'session/new', {
        cwd: entry.state.cwd, mcpServers: [], ...(entry.state.nativeId ? { sessionId: entry.state.nativeId } : {})
      }, 60_000)
      if (entry.connection !== peer || this.disposed || entry.stopping) throw new Error('连接已取消。')
      if (!entry.state.nativeId) {
        if (typeof response.sessionId !== 'string' || !response.sessionId) throw new Error('Doubao 未返回会话 ID。')
        entry.state.nativeId = response.sessionId
      }
      if (entry.loading && entry.replay.length) entry.state.messages = entry.replay
      entry.loading = false
      entry.replay = []
      entry.state.configOptions = configOptions(response.configOptions)
      entry.state.modes = (response.modes?.availableModes ?? []).filter((mode: any) => typeof mode.id === 'string').map((mode: any) => ({ id: mode.id, name: String(mode.name || mode.id) }))
      entry.state.mode = response.modes?.currentModeId ?? 'default'
      entry.state.status = 'ready'
      this.changed(entry)
    } catch (error) {
      entry.loading = false
      if (entry.connection === peer) entry.connection = undefined
      await peer.close()
      throw new Error(`${errorText(error)}\n若尚未登录，请在本机终端执行 doubao login，然后重新连接。`)
    }
  }

  private notification(entry: Entry, params: any): void {
    if (params?.sessionId !== entry.state.nativeId && !(entry.loading && params?.sessionId)) {
      // New sessions may send option updates before session/new returns, but never transcript text.
      if (entry.state.nativeId || entry.state.status !== 'connecting') return
    }
    const update = params?.update
    if (!update || typeof update.sessionUpdate !== 'string') return
    const messages = entry.loading ? entry.replay : entry.state.messages
    const roles: Record<string, Message['role']> = { agent_message_chunk: 'assistant', agent_thought_chunk: 'thought', user_message_chunk: 'user' }
    const role = roles[update.sessionUpdate]
    if (role && update.content?.type === 'text' && typeof update.content.text === 'string') {
      if (role === 'user' && !entry.loading) return // The sent user prompt already has a local receipt.
      const last = messages.at(-1)
      if (last?.role === role) last.text = bounded(last.text + update.content.text)
      else messages.push({ id: randomUUID(), role, text: bounded(update.content.text) })
    } else if (['tool_call', 'tool_call_update'].includes(update.sessionUpdate) && typeof update.toolCallId === 'string') {
      const id = 'tool:' + update.toolCallId
      let message = messages.find((message) => message.id === id)
      if (!message) { message = { id, role: 'tool', text: '', title: '工具调用' }; messages.push(message) }
      if (update.title) message.title = String(update.title).slice(0, 200)
      if (update.status) message.status = String(update.status)
      const content = (Array.isArray(update.content) ? update.content : []).map((x: any) => x.content?.type === 'text' ? x.content.text : x.type === 'diff' ? `${x.path ?? ''}\n${x.newText ?? ''}` : '').filter(Boolean).join('\n')
      if (content) message.text = bounded(content)
      else if (update.rawOutput !== undefined) message.text = bounded(typeof update.rawOutput === 'string' ? update.rawOutput : JSON.stringify(update.rawOutput))
      else if (update.rawInput !== undefined) message.text = bounded(JSON.stringify(update.rawInput, null, 2))
    } else if (update.sessionUpdate === 'config_option_update') entry.state.configOptions = configOptions(update.configOptions)
    else if (update.sessionUpdate === 'current_mode_update' && typeof update.currentModeId === 'string') entry.state.mode = update.currentModeId
    else if (update.sessionUpdate === 'session_info_update' && typeof update.title === 'string') entry.state.title = update.title.slice(0, 100)
    if (!entry.loading) this.changed(entry, false)
  }

  private async request(entry: Entry, method: string, params: any, signal: AbortSignal): Promise<any> {
    if (params?.sessionId && params.sessionId !== entry.state.nativeId) throw new Error('ACP 请求不属于这段会话。')
    if (entry.stopping || signal.aborted) return method === 'session/request_permission' ? { outcome: { outcome: 'cancelled' } } : { action: 'cancel' }
    let approval: Approval
    if (method === 'session/request_permission') {
      if (!Array.isArray(params.options)) throw new Error('工具审批缺少选项。')
      approval = { id: randomUUID(), kind: 'permission', title: String(params.toolCall?.title || '工具需要审批').slice(0, 200),
        detail: bounded(JSON.stringify(params.toolCall?.rawInput ?? params.toolCall?.content ?? {}, null, 2), 4000),
        options: params.options.filter((x: any) => typeof x.optionId === 'string').map((x: any) => ({ id: x.optionId, name: String(x.name || x.optionId), kind: String(x.kind || '') })) }
    } else if (method === 'elicitation/create') {
      const schema = params.requestedSchema
      if (!schema || schema.type !== 'object' || !schema.properties || Object.keys(schema.properties).length > 12) throw new Error('暂不支持这种问答表单。')
      if (Object.values(schema.properties).some((field: any) => !field || !['string', 'boolean', 'integer', 'number'].includes(field.type))) throw new Error('暂不支持嵌套或文件类型的问答表单。')
      approval = { id: randomUUID(), kind: 'question', title: String(params.message || 'Doubao 需要补充信息').slice(0, 200), detail: '', schema, options: [] }
    } else throw new Error(`暂不支持 ACP 客户端请求：${method}`)
    return new Promise((resolve) => {
      const finish = (value: any) => {
        signal.removeEventListener('abort', cancelled)
        entry.answers.delete(approval.id)
        entry.state.approvals = entry.state.approvals.filter((x) => x.id !== approval.id)
        if (!entry.stopping && entry.state.status === 'waiting') entry.state.status = entry.answers.size ? 'waiting' : 'working'
        this.changed(entry)
        resolve(value)
      }
      const cancelled = () => finish(approval.kind === 'permission' ? { outcome: { outcome: 'cancelled' } } : { action: 'cancel' })
      entry.answers.set(approval.id, { approval, resolve: finish })
      entry.state.approvals.push(approval)
      entry.state.status = 'waiting'
      signal.addEventListener('abort', cancelled, { once: true })
      this.changed(entry)
      if (signal.aborted) cancelled()
    })
  }

  async answer(id: string, requestId: string, optionId?: string, content?: Record<string, unknown>, reject = false): Promise<Session> {
    const entry = this.require(id)
    const pending = entry.answers.get(requestId)
    if (!pending) throw new Error('这项请求已结束，不能再次审批。')
    if (pending.approval.kind === 'permission') {
      if (reject) pending.resolve({ outcome: { outcome: 'cancelled' } })
      else {
        if (!pending.approval.options.some((option) => option.id === optionId)) throw new Error('无效的审批选项。')
        pending.resolve({ outcome: { outcome: 'selected', optionId } })
      }
    } else {
      if (!reject) validateAnswer(pending.approval.schema!, content ?? {})
      pending.resolve(reject ? { action: 'decline' } : { action: 'accept', content: content ?? {} })
    }
    return this.snapshot(entry)
  }

  async send(id: string, text: string): Promise<Session> {
    const entry = this.require(id)
    if (!text.trim() || text.length > 200_000) throw new Error('请输入消息，最多 200,000 个字符。')
    if (busy(entry.state) || entry.configuring) throw new Error('请等待当前操作完成，再发送下一条消息。')
    await this.connect(entry)
    if (busy(entry.state) || entry.configuring) throw new Error('当前对话正在处理其他操作。')
    entry.stopping = false
    entry.state.status = 'working'
    entry.state.error = undefined
    if (entry.state.title === '新对话') entry.state.title = text.trim().slice(0, 60)
    entry.state.messages.push({ id: randomUUID(), role: 'user', text: bounded(text) })
    this.changed(entry)
    try { await this.persist(entry) }
    catch (error) { this.failure(entry, error); throw error }
    if (entry.stopping || this.disposed) throw new Error('消息已取消，未提交给 Doubao。')
    const peer = entry.connection!
    entry.prompt = (async () => {
      try {
        const reply = await peer.call('session/prompt', { sessionId: entry.state.nativeId, prompt: [{ type: 'text', text }] }, 0)
        if (reply.stopReason !== 'end_turn' && reply.stopReason !== 'cancelled') entry.state.messages.push({ id: randomUUID(), role: 'notice', text: `本轮结束：${reply.stopReason ?? '未知原因'}` })
        entry.state.status = entry.stopping || reply.stopReason === 'cancelled' ? 'stopped' : 'ready'
      } catch (error) {
        if (entry.stopping) entry.state.status = 'stopped'
        else this.failure(entry, error)
      } finally {
        this.clearAnswers(entry)
        entry.prompt = undefined
        this.changed(entry)
        await this.persist(entry).catch((error) => { entry.state.error = `对话保存失败：${errorText(error)}`; this.publish(entry) })
      }
    })()
    return this.snapshot(entry)
  }

  private failure(entry: Entry, error: unknown): void {
    entry.state.status = entry.stopping ? 'stopped' : 'error'
    entry.state.error = entry.stopping ? undefined : errorText(error)
    this.changed(entry)
  }

  private clearAnswers(entry: Entry): void {
    for (const { approval, resolve } of [...entry.answers.values()]) resolve(approval.kind === 'permission' ? { outcome: { outcome: 'cancelled' } } : { action: 'cancel' })
    entry.state.approvals = []
  }

  async stop(id: string): Promise<Session> {
    const entry = this.require(id)
    if (entry.stoppingTask) { await entry.stoppingTask; return this.snapshot(entry) }
    entry.stoppingTask = (async () => {
      entry.stopping = true
      entry.state.status = 'stopping'
      const prompt = entry.prompt
      this.clearAnswers(entry)
      this.changed(entry)
      if (entry.connection && !entry.connection.isClosed) entry.connection.notify('session/cancel', { sessionId: entry.state.nativeId })
      let timer: ReturnType<typeof setTimeout> | undefined
      const finished = await Promise.race([prompt?.then(() => true) ?? Promise.resolve(true), new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), 10_000) })])
      clearTimeout(timer)
      if (!finished) await this.disconnect(id)
      entry.state.status = 'stopped'
      this.changed(entry)
      await this.persist(entry)
    })()
    try { await entry.stoppingTask }
    finally { entry.stoppingTask = undefined }
    return this.snapshot(entry)
  }

  async disconnect(id: string): Promise<Session> {
    const entry = this.require(id)
    if (entry.disconnecting) { await entry.disconnecting; return this.snapshot(entry) }
    entry.stopping = true
    entry.state.status = 'stopping'
    this.clearAnswers(entry)
    this.changed(entry)
    const peer = entry.connection
    const prompt = entry.prompt
    entry.connection = undefined
    entry.disconnecting = (async () => {
      try {
        if (peer && !peer.isClosed && entry.state.nativeId) peer.notify('session/cancel', { sessionId: entry.state.nativeId })
        if (peer) await peer.close()
        if (prompt) await prompt
      } finally {
        entry.state.status = 'stopped'
        this.changed(entry)
        await this.persist(entry)
      }
    })()
    try { await entry.disconnecting }
    finally { entry.disconnecting = undefined }
    return this.snapshot(entry)
  }

  async configure(id: string, key: string, value: string, mode = false): Promise<Session> {
    const entry = this.require(id)
    if (busy(entry.state) || entry.configuring) throw new Error('请在本轮结束后修改配置。')
    if (mode ? !entry.state.modes.some((x) => x.id === value) : !entry.state.configOptions.some((x) => x.id === key && x.options.some((option) => option.value === value))) throw new Error('配置值不在 Doubao 提供的可选项中。')
    entry.configuring = true
    try {
      await this.connect(entry)
      const response = await entry.connection!.call(mode ? 'session/set_mode' : 'session/set_config_option', {
        sessionId: entry.state.nativeId, ...(mode ? { modeId: value } : { configId: key, value })
      })
      if (mode) entry.state.mode = value
      else if (response.configOptions) entry.state.configOptions = configOptions(response.configOptions)
      this.changed(entry)
      await this.persist(entry)
      return this.snapshot(entry)
    } finally { entry.configuring = false }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    for (const entry of this.entries.values()) {
      clearTimeout(entry.publishTimer); clearTimeout(entry.saveTimer)
      if (busy(entry.state)) entry.state.messages.push({ id: randomUUID(), role: 'notice', text: '插件停止时本轮尚未结束。恢复后先确认最后一步是否完成。' })
      entry.stopping = true; this.clearAnswers(entry)
      if (entry.connection && !entry.connection.isClosed && entry.state.nativeId) entry.connection.notify('session/cancel', { sessionId: entry.state.nativeId })
    }
    await Promise.all([...this.entries.values()].map(async (entry) => {
      await entry.connection?.close()
      entry.connection = undefined
      await entry.prompt
      entry.state.status = 'stopped'
      await this.persist(entry)
    }))
    await this.saveQueue
  }
}

export function validateAnswer(schema: Record<string, any>, content: Record<string, unknown>): void {
  const properties = schema.properties ?? {}
  for (const name of Object.keys(content)) if (!Object.hasOwn(properties, name)) throw new Error(`未知字段：${name}`)
  for (const name of schema.required ?? []) if (!Object.hasOwn(content, name) || content[name] === '') throw new Error(`请填写 ${name}`)
  for (const [name, value] of Object.entries(content)) {
    const field = properties[name]
    if (field.type === 'string' && typeof value !== 'string' || field.type === 'boolean' && typeof value !== 'boolean' || ['number', 'integer'].includes(field.type) && (typeof value !== 'number' || !Number.isFinite(value))) throw new Error(`${name} 的类型不正确。`)
    if (field.type === 'integer' && !Number.isInteger(value)) throw new Error(`${name} 必须是整数。`)
    if (field.enum && !field.enum.includes(value)) throw new Error(`${name} 的值不在选项中。`)
    if (typeof value === 'number' && (field.minimum !== undefined && value < field.minimum || field.maximum !== undefined && value > field.maximum)) throw new Error(`${name} 超出允许范围。`)
    if (typeof value === 'string' && (field.minLength !== undefined && value.length < field.minLength || field.maxLength !== undefined && value.length > field.maxLength)) throw new Error(`${name} 长度不符合要求。`)
  }
}

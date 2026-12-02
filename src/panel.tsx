import { atom, Badge, Box, Button, Callout, Checkbox, CodeView, Collapsible, EmptyState, Heading, Input, Markdown, plugin, read, Row, Select, set, Spinner, Stack, Text, Textarea, update, type PanelContext } from 'orca'
import type { Approval, Bootstrap, Message, Session } from './protocol'

const data = atom<Bootstrap>({ workspaces: [], sessions: [], defaultDirectory: '', activeWorkspaceId: null })
const selected = atom('selected', '', { persist: 'plugin' })
const directory = atom('directory', '', { persist: 'plugin' })
const draft = atom('draft', '', { persist: 'plugin' })
const loading = atom(true)
const acting = atom(false)
const error = atom('')
const answers = atom<Record<string, unknown>>({})
const statuses: Record<Session['status'], string> = { connecting: '连接中', ready: '已连接', working: '正在处理', waiting: '等待你确认', stopping: '正在停止', stopped: '已断开或停止', error: '连接异常' }
const modeNames: Record<string, string> = { default: '逐次确认', plan: '规划', bypass_permissions: '允许所有操作' }
const isWorking = (session?: Session) => !!session && ['working', 'waiting', 'connecting', 'stopping'].includes(session.status)
const current = () => read(data).sessions.find((session) => session.id === read(selected))

function accept(session: Session): void {
  update(data, (previous) => {
    const existing = previous.sessions.find((item) => item.id === session.id)
    if (existing && existing.updatedAt > session.updatedAt) return previous
    return { ...previous, sessions: [session, ...previous.sessions.filter((item) => item.id !== session.id)].sort((a, b) => b.updatedAt - a.updatedAt) }
  })
}

async function act(fn: () => Promise<void>): Promise<void> {
  if (read(acting)) return
  set(acting, true)
  set(error, '')
  try { await fn() }
  catch (reason) { set(error, reason instanceof Error ? reason.message : String(reason)) }
  finally { set(acting, false) }
}

async function connect(fresh = false): Promise<void> {
  const session = fresh ? undefined : current()
  const cwd = session?.cwd || read(directory).trim()
  await act(async () => {
    if (!cwd) throw new Error('请选择工作区，或填写本机工作目录。')
    const opened = await plugin.request('doubao.open', { cwd, ...(session ? { id: session.id } : {}) }, { timeoutMs: 120_000 })
    accept(opened)
    set(selected, opened.id)
  })
}

async function send(): Promise<void> {
  const session = current()
  const text = read(draft)
  if (!session || !text.trim()) return
  await act(async () => {
    accept(await plugin.request('doubao.send', { id: session.id, text }, { timeoutMs: 120_000 }))
    if (read(draft) === text) set(draft, '')
  })
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('doubao.changed', (session) => { if (!ctx.signal.aborted) accept(session) }))
  void plugin.request('doubao.bootstrap', undefined, { signal: ctx.signal }).then((initial) => {
    if (ctx.signal.aborted) return
    // An event may have arrived while the bootstrap request was in flight.
    const live = read(data).sessions
    set(data, initial)
    for (const session of live) accept(session)
    if (!initial.sessions.some((session) => session.id === read(selected))) set(selected, initial.sessions[0]?.id ?? '')
    if (!read(directory)) set(directory, initial.workspaces.find((workspace) => workspace.id === initial.activeWorkspaceId)?.path || initial.defaultDirectory)
    set(loading, false)
  }).catch((reason) => {
    if (!ctx.signal.aborted) { set(error, reason instanceof Error ? reason.message : String(reason)); set(loading, false) }
  })
}

function MessageView({ message }: { message: Message }) {
  if (message.role === 'thought') return <Collapsible title="思考过程"><Markdown content={message.text} /></Collapsible>
  if (message.role === 'tool') return <Collapsible title={message.title || '工具调用'} description={message.status}>
    <CodeView code={message.text} wrap maxHeight="md" />
  </Collapsible>
  if (message.role === 'notice') return <Callout tone="warning"><Text size="sm">{message.text}</Text></Callout>
  return <Box padding="md" radius="md" background={message.role === 'user' ? 'muted' : 'card'} border>
    <Text size="xs" muted weight="semibold">{message.role === 'user' ? '你' : 'Doubao'}</Text>
    <Markdown content={message.text} />
  </Box>
}

function QuestionField({ approval, name, field }: { approval: Approval; name: string; field: any }) {
  const key = `${approval.id}:${name}`
  const value = read(answers)[key] ?? field.default ?? (field.type === 'boolean' ? false : '')
  const change = (next: unknown) => update(answers, (previous) => ({ ...previous, [key]: next }))
  const label = String(field.title || name)
  if (field.type === 'boolean') return <Checkbox label={label} checked={Boolean(value)} onChange={change} />
  if (Array.isArray(field.enum)) return <Select label={label} value={String(value)} placeholder="请选择" options={field.enum.map((item: unknown) => ({ value: String(item), label: String(item) }))} onChange={change} />
  return <Input label={label} value={String(value)} placeholder={field.description} onChange={change} />
}

function ApprovalView({ session, approval }: { session: Session; approval: Approval }) {
  const submit = (optionId?: string, reject = false) => act(async () => {
    const required = Array.isArray(approval.schema?.required) ? approval.schema.required : []
    const content = Object.fromEntries(Object.entries(approval.schema?.properties ?? {}).flatMap(([name, field]) => {
      const spec = field as any
      const fieldKey = `${approval.id}:${name}`
      const provided = Object.hasOwn(read(answers), fieldKey)
      let value = read(answers)[fieldKey] ?? spec.default ?? (spec.type === 'boolean' ? false : '')
      if (!required.includes(name) && spec.default === undefined && (!provided || value === '')) return []
      if (['integer', 'number'].includes(spec.type) && value !== '') value = Number(value)
      return [[name, value]]
    }))
    accept(await plugin.request('doubao.answer', { id: session.id, requestId: approval.id, ...(optionId ? { optionId } : {}), ...(approval.kind === 'question' ? { content } : {}), reject }))
  })
  return <Callout tone="warning" title={approval.title} icon="check">
    <Stack gap="sm">
      {approval.detail && <CodeView code={approval.detail} language="json" wrap maxHeight="sm" />}
      {approval.kind === 'question' && Object.entries(approval.schema?.properties ?? {}).map(([name, field]) => <QuestionField key={name} approval={approval} name={name} field={field} />)}
      <Row gap="sm" wrap>
        {approval.kind === 'permission' ? approval.options.map((option) => <Button key={option.id} disabled={read(acting)} tone={option.kind.startsWith('reject') ? 'neutral' : 'accent'} variant={option.kind.startsWith('reject') ? 'outline' : 'solid'} onPress={() => submit(option.id)}>
          {option.kind === 'allow_once' ? '允许一次' : option.kind === 'reject_once' ? '拒绝' : option.name}
        </Button>) : <Button disabled={read(acting)} onPress={() => submit()}>提交回答</Button>}
        <Button variant="ghost" disabled={read(acting)} onPress={() => submit(undefined, true)}>取消请求</Button>
      </Row>
    </Stack>
  </Callout>
}

export default function Panel() {
  const session = current()
  const pending = read(acting)
  const working = isWorking(session)
  const bootstrap = read(data)
  return <Stack gap="md">
    <Row justify="between" align="center">
      <Heading>Doubao</Heading>
      <Badge tone={session?.status === 'error' ? 'danger' : session?.status === 'waiting' ? 'warning' : working ? 'accent' : 'neutral'}>{session ? statuses[session.status] : '尚未连接'}</Badge>
    </Row>
    {read(loading) ? <Spinner label="读取工作区与会话" /> : <Stack gap="sm">
      {bootstrap.workspaces.length > 0 && <Select label="工作区" value={bootstrap.workspaces.find((workspace) => workspace.path === read(directory))?.id ?? ''} placeholder="选择本机工作区" options={bootstrap.workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name }))} onChange={(id) => set(directory, bootstrap.workspaces.find((workspace) => workspace.id === id)?.path || '')} />}
      <Input label="工作目录" value={read(directory)} placeholder="本机目录的绝对路径" onChange={(value) => set(directory, value)} />
      {bootstrap.sessions.length > 0 && <Select label="会话" value={read(selected)} options={bootstrap.sessions.slice(0, 200).map((item) => ({ value: item.id, label: item.title }))} onChange={(id) => { set(selected, id); set(error, '') }} />}
      <Row gap="sm" wrap>
        <Button size="sm" variant="outline" disabled={pending} onPress={() => connect(true)}>新对话</Button>
        {session && !working && <Button size="sm" variant="outline" disabled={pending || session.status === 'ready'} onPress={() => connect()}>恢复连接</Button>}
        {session && <Button size="sm" variant="ghost" disabled={pending} onPress={() => act(async () => accept(await plugin.request('doubao.disconnect', { id: session.id }, { timeoutMs: 30_000 })))}>断开</Button>}
      </Row>
    </Stack>}
    {read(error) && <Callout tone="danger" title="操作未完成"><Text>{read(error)}</Text></Callout>}
    {session?.error && <Callout tone="danger" title="Doubao"><Text>{session.error}</Text></Callout>}
    {session ? <Stack gap="md">
      <Text size="xs" muted truncate>{session.cwd}</Text>
      {session.configOptions.map((option) => <Select key={option.id} label={option.id === 'model' ? '模型' : option.id === 'effort' ? '推理强度' : option.name} value={option.currentValue} options={option.options.map((item) => ({ value: item.value, label: item.name }))} disabled={pending || working} onChange={(value) => act(async () => accept(await plugin.request('doubao.configure', { id: session.id, key: option.id, value })))} />)}
      {session.modes.length > 0 && <Select label="模式" value={session.mode} options={session.modes.map((mode) => ({ value: mode.id, label: modeNames[mode.id] || mode.name }))} disabled={pending || working} onChange={(value) => act(async () => accept(await plugin.request('doubao.mode', { id: session.id, value })))} />}
      <Box gap="md" maxHeight={460} scroll="y">
        {session.messages.length ? session.messages.map((message) => <MessageView key={message.id} message={message} />) : <EmptyState icon="bot" title="开始一段对话" description="让 Doubao 阅读项目、分析问题或完成任务。" />}
      </Box>
      {session.approvals.map((approval) => <ApprovalView key={approval.id} session={session} approval={approval} />)}
      {session.status === 'working' && <Spinner label="Doubao 正在处理" />}
      <Textarea label="消息" labelHidden rows={4} placeholder="给 Doubao 发消息…" value={read(draft)} maxLength={16_000} disabled={pending || working} onChange={(value) => set(draft, value)} />
      <Row justify="between">
        <Button disabled={pending || working || !read(draft).trim()} onPress={send}>发送</Button>
        {working && <Button tone="danger" variant="outline" disabled={pending || session.status === 'stopping'} onPress={() => act(async () => accept(await plugin.request('doubao.stop', { id: session.id }, { timeoutMs: 30_000 })))}>停止</Button>}
      </Row>
    </Stack> : !read(loading) && <EmptyState icon="bot" title="连接本机 Doubao" description="选择工作目录后点击“新对话”。首次使用前，在本机终端执行 doubao login。" />}
  </Stack>
}

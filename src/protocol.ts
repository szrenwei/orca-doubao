export type Message = {
  id: string
  role: 'user' | 'assistant' | 'thought' | 'tool' | 'notice'
  text: string
  title?: string
  status?: string
}
export type ConfigOption = {
  id: string
  name: string
  category?: string
  currentValue: string
  options: { value: string; name: string }[]
}
export type Approval = {
  id: string
  kind: 'permission' | 'question'
  title: string
  detail: string
  options: { id: string; name: string; kind: string }[]
  schema?: Record<string, unknown>
}
export type Session = {
  id: string
  cwd: string
  title: string
  nativeId?: string
  status: 'connecting' | 'ready' | 'working' | 'waiting' | 'stopping' | 'stopped' | 'error'
  messages: Message[]
  approvals: Approval[]
  configOptions: ConfigOption[]
  modes: { id: string; name: string }[]
  mode: string
  error?: string
  updatedAt: number
}
export type Workspace = { id: string; name: string; path: string }
export type Bootstrap = {
  workspaces: Workspace[]
  sessions: Session[]
  defaultDirectory: string
  activeWorkspaceId: string | null
}

declare module 'orca' {
  interface PluginRequests {
    'doubao.bootstrap': { output: Bootstrap }
    'doubao.open': { input: { cwd: string; id?: string }; output: Session }
    'doubao.send': { input: { id: string; text: string }; output: Session }
    'doubao.stop': { input: { id: string }; output: Session }
    'doubao.disconnect': { input: { id: string }; output: Session }
    'doubao.answer': { input: { id: string; requestId: string; optionId?: string; content?: Record<string, unknown>; reject?: boolean }; output: Session }
    'doubao.configure': { input: { id: string; key: string; value: string }; output: Session }
    'doubao.mode': { input: { id: string; value: string }; output: Session }
  }
  interface PluginPanelEvents {
    'doubao.changed': Session
  }
}

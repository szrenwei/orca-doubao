import type { Bootstrap, Session } from './protocol'

export const fixtureSession: Session = {
  id: 'demo', cwd: '/tmp/doubao-example', title: '检查项目结构', nativeId: 'acp-demo', status: 'ready', updatedAt: 1,
  messages: [{ id: 'u1', role: 'user', text: '帮我检查项目结构。' }, { id: 'a1', role: 'assistant', text: '项目由 **界面** 和 **会话管理** 两部分组成。\n\n```ts\nconst agent = "Doubao"\n```' }], approvals: [],
  configOptions: [{ id: 'model', name: 'Model', category: 'model', currentValue: 'default', options: [{ value: 'default', name: '默认模型' }] }],
  modes: [{ id: 'default', name: 'Default' }, { id: 'plan', name: 'Plan' }], mode: 'default'
}
export const fixtureBootstrap = (session?: Session): Bootstrap => ({ workspaces: [], sessions: session ? [session] : [], defaultDirectory: '/tmp/doubao-example', activeWorkspaceId: null })

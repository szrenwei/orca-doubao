import type { OrcaWorkerApi } from 'orca/worker'
import type { Bootstrap } from './protocol'
import { Sessions } from './sessions'

let sessions: Sessions | undefined

export default function activate(orca: OrcaWorkerApi): void {
  const manager = new Sessions({ storage: orca.storage, command: async () => String(await orca.settings.get('command') || 'doubao'),
    publish: (session) => orca.panels.post('doubao.changed', session) })
  sessions = manager
  orca.panels.handle('doubao.bootstrap', async (): Promise<Bootstrap> => {
    const [workspaces, context, history, directory] = await Promise.all([
      orca.host.call('workspace.list', {}), orca.host.call('workspace.readContext', {}), manager.list(), orca.settings.get('defaultDirectory')
    ])
    return { workspaces: workspaces.workspaces.filter((w) => (!w.hostId || w.hostId === 'local') && !/^(?:\\\\wsl|\/\/wsl)/i.test(w.path)).map((w) => ({ id: w.id, name: w.name, path: w.path })),
      activeWorkspaceId: context?.workspaceId ?? null, sessions: history, defaultDirectory: typeof directory === 'string' ? directory : '' }
  })
  orca.panels.handle('doubao.open', ({ cwd, id }, ctx) => manager.open(cwd, id, ctx.signal))
  orca.panels.handle('doubao.send', ({ id, text }) => manager.send(id, text))
  orca.panels.handle('doubao.stop', ({ id }) => manager.stop(id))
  orca.panels.handle('doubao.disconnect', ({ id }) => manager.disconnect(id))
  orca.panels.handle('doubao.answer', ({ id, requestId, optionId, content, reject }) => manager.answer(id, requestId, optionId, content, reject))
  orca.panels.handle('doubao.configure', ({ id, key, value }) => manager.configure(id, key, value))
  orca.panels.handle('doubao.mode', ({ id, value }) => manager.configure(id, 'mode', value, true))
}

export async function deactivate(): Promise<void> {
  await sessions?.dispose()
  sessions = undefined
}

import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

test('bootstrap lists only local workspaces and never starts a provider', async () => {
  const host = mockHost({ capabilities: ['storage:own', 'workspace:read', 'settings:own'], results: {
    'workspace.list': { workspaces: [
      { id: 'local', kind: 'folder', name: '项目', project: null, path: '/tmp/project', branch: null, hostId: 'local' },
      { id: 'remote', kind: 'folder', name: '远程', project: null, path: '/tmp/remote', branch: null, hostId: 'ssh:server' }
    ], truncated: false },
    'workspace.readContext': { workspaceId: 'local', displayName: '项目', branch: '', terminals: [] }
  } })
  const worker = await mountWorker(main, { host })
  const result = await worker.request('doubao.bootstrap')
  assert.deepEqual(result.workspaces, [{ id: 'local', name: '项目', path: '/tmp/project' }])
  assert.equal(result.activeWorkspaceId, 'local')
  assert.deepEqual(result.sessions, [])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

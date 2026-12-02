import { defineCheck } from 'orca/testing'
import { fixtureBootstrap, fixtureSession } from './fixtures'

export default defineCheck({
  fresh: { requests: { 'doubao.bootstrap': () => fixtureBootstrap() } },
  conversation: { requests: { 'doubao.bootstrap': () => fixtureBootstrap(fixtureSession) } },
  approval: { requests: { 'doubao.bootstrap': () => fixtureBootstrap({ ...fixtureSession, status: 'waiting', approvals: [{ id: 'approval-1', kind: 'permission', title: '写入 README.md', detail: '{ "path": "README.md" }', options: [{ id: 'allow', kind: 'allow_once', name: 'Allow once' }, { id: 'reject', kind: 'reject_once', name: 'Reject' }] }] }) } },
  disconnected: { requests: { 'doubao.bootstrap': () => fixtureBootstrap({ ...fixtureSession, status: 'error', error: '连接已结束，请恢复后继续。' }) } }
})

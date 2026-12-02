import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, test } from 'orca/testing'
import { Sessions, validateAnswer } from './sessions'
import type { Session } from './protocol'

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-acp.mjs')

async function harness(withHelper = false) {
  const cwd = await mkdtemp(join(tmpdir(), 'doubao-contract-'))
  const saved = new Map<string, unknown>()
  const snapshots = new Map<string, Session>()
  const listeners = new Set<() => void>()
  const deps = { storage: { get: async (key: string) => saved.get(key), set: async (key: string, value: unknown) => { saved.set(key, structuredClone(value)) }, delete: async (key: string) => { saved.delete(key) } },
    command: async () => 'test', publish: (state: Session) => { snapshots.set(state.id, state); for (const wake of listeners) wake() },
    launch: async (_command: string, directory: string) => ({ command: process.execPath, args: [fixture, ...(withHelper ? ['--with-helper'] : [])], cwd: directory }) }
  const manager = new Sessions(deps)
  const wait = (id: string, predicate: (session: Session) => boolean) => new Promise<Session>((resolve, reject) => {
    const timer = setTimeout(() => { listeners.delete(check); reject(new Error('等待会话状态超时')) }, 5000)
    const check = () => { const value = snapshots.get(id); if (value && predicate(value)) { clearTimeout(timer); listeners.delete(check); resolve(value) } }
    listeners.add(check); check()
  })
  return { cwd, manager, wait, deps, saved, close: async () => { await manager.dispose(); await rm(cwd, { recursive: true, force: true }) } }
}

test('negotiates fragmented UTF-8, streams replies and restores without replay duplicates', async () => {
  const h = await harness()
  try {
    const session = await h.manager.open(h.cwd)
    assert.equal(session.nativeId, 'native-1')
    await h.manager.send(session.id, 'hello')
    await h.wait(session.id, (state) => state.status === 'ready' && state.messages.some((message) => message.text === '你好'))
    await h.manager.disconnect(session.id)
    const resumed = await h.manager.open(h.cwd, session.id)
    assert.equal(resumed.nativeId, 'native-1')
    assert.equal(resumed.messages.filter((message) => message.text === '你好').length, 1)
    assert.equal(resumed.messages.filter((message) => message.text === 'hello').length, 1)
    const configured = await h.manager.configure(session.id, 'model', 'other')
    assert.equal(configured.configOptions[0].currentValue, 'other')
    await assert.rejects(h.manager.configure(session.id, 'model', 'unknown'), /可选项/)
  } finally { await h.close() }
})

test('only forwards offered approval options and refuses a second approval', async () => {
  const h = await harness()
  try {
    const session = await h.manager.open(h.cwd)
    await h.manager.send(session.id, 'approval')
    const waiting = await h.wait(session.id, (state) => state.status === 'waiting')
    const requestId = waiting.approvals[0].id
    await assert.rejects(h.manager.answer(session.id, requestId, 'made-up'), /无效/)
    await h.manager.answer(session.id, requestId, 'allow_once')
    await h.wait(session.id, (state) => state.status === 'ready' && state.messages.some((message) => message.text === '已允许'))
    await assert.rejects(h.manager.answer(session.id, requestId, 'allow_once'), /已结束/)
  } finally { await h.close() }
})

test('stop withdraws pending approvals and settles the prompt', async () => {
  const h = await harness()
  try {
    const session = await h.manager.open(h.cwd)
    await h.manager.send(session.id, 'approval')
    await h.wait(session.id, (state) => state.status === 'waiting')
    const stopped = await h.manager.stop(session.id)
    assert.equal(stopped.status, 'stopped')
    assert.deepEqual(stopped.approvals, [])
    await h.manager.send(session.id, 'wait')
    const again = await h.manager.stop(session.id)
    assert.equal(again.status, 'stopped')
  } finally { await h.close() }
})

test('provider exit marks failure and preserves the unsatisfied user message', async () => {
  const h = await harness()
  try {
    const session = await h.manager.open(h.cwd)
    await h.manager.send(session.id, 'crash')
    const failed = await h.wait(session.id, (state) => state.status === 'error')
    assert.ok(failed.messages.some((message) => message.role === 'user' && message.text === 'crash'))
    assert.ok(failed.error)
    await h.manager.dispose()
    const restoredManager = new Sessions(h.deps)
    try { assert.equal((await restoredManager.list())[0].nativeId, 'native-1') }
    finally { await restoredManager.dispose() }
  } finally { await h.close() }
})

test('invalid protocol output fails rather than leaving the chat working', async () => {
  const h = await harness()
  try {
    const session = await h.manager.open(h.cwd)
    await h.manager.send(session.id, 'bad')
    const failed = await h.wait(session.id, (state) => state.status === 'error')
    assert.match(failed.error ?? '', /非 JSON-RPC/)
  } finally { await h.close() }
})

test('question answers enforce required fields, types and allowed values', () => {
  const schema = { type: 'object', required: ['choice'], properties: { choice: { type: 'string', enum: ['a', 'b'] }, count: { type: 'integer', minimum: 1 } } }
  assert.throws(() => validateAnswer(schema, {}), /请填写/)
  assert.throws(() => validateAnswer(schema, { choice: 'c' }), /不在选项/)
  assert.throws(() => validateAnswer(schema, { choice: 'a', count: 1.5 }), /整数/)
  validateAnswer(schema, { choice: 'b', count: 2 })
})

test('disconnect rejects a new send and reconnect until the old process group is closed', async () => {
  if (process.platform === 'win32') return
  const h = await harness(true)
  try {
    const session = await h.manager.open(h.cwd)
    await h.manager.send(session.id, 'wait')
    const closing = h.manager.disconnect(session.id)
    // The old prompt settles first; its stopped publication must not open the lock.
    await h.wait(session.id, (state) => state.status === 'stopped')
    await assert.rejects(h.manager.send(session.id, 'hello'), /停止后再恢复|当前操作/)
    await assert.rejects(h.manager.open(h.cwd, session.id), /停止后再恢复/)
    assert.equal((await closing).status, 'stopped')
  } finally { await h.close() }
})

test('stop stays locked while the old prompt waits for persistence', async () => {
  const h = await harness()
  let release = () => {}
  try {
    const session = await h.manager.open(h.cwd)
    await h.manager.send(session.id, 'wait')
    const original = h.deps.storage.set
    let blockOnce = true
    let reached = () => {}
    const blocked = new Promise<void>((resolve) => { reached = resolve })
    const gate = new Promise<void>((resolve) => { release = resolve })
    h.deps.storage.set = async (key, value) => {
      if (blockOnce && (value as Session)?.status === 'stopped') { blockOnce = false; reached(); await gate }
      await original(key, value)
    }
    const stopping = h.manager.stop(session.id)
    await blocked
    await assert.rejects(h.manager.send(session.id, 'hello'), /停止后再恢复|当前操作/)
    await assert.rejects(h.manager.open(h.cwd, session.id), /停止后再恢复/)
    release()
    assert.equal((await stopping).status, 'stopped')
  } finally { release(); await h.close() }
})

test('cancelled open handles cleanup storage failure without an unhandled rejection', async () => {
  const h = await harness()
  const controller = new AbortController()
  const original = h.deps.storage.set
  let id = ''
  h.deps.storage.set = async (_key, value) => {
    if ((value as Session)?.id) id = (value as Session).id
    controller.abort()
    throw new Error('STORAGE_UNAVAILABLE')
  }
  try {
    await assert.rejects(h.manager.open(h.cwd, undefined, controller.signal), /STORAGE_UNAVAILABLE/)
    const state = await h.wait(id, (session) => Boolean(session.error?.includes('清理失败')))
    assert.match(state.error ?? '', /STORAGE_UNAVAILABLE/)
  } finally { h.deps.storage.set = original; await h.close() }
})

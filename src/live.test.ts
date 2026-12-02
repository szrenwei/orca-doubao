import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Sessions } from './sessions'
import type { Session } from './protocol'

test('real Doubao ACP: open, prompt, model configuration and resume', { skip: process.env.DOUBAO_LIVE_TEST !== '1', timeout: 180_000 }, async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'doubao-live-'))
  const storage = new Map<string, unknown>()
  let done: (state: Session) => void = () => {}
  const completion = new Promise<Session>((resolve) => { done = resolve })
  const manager = new Sessions({ storage: { get: async (key) => storage.get(key), set: async (key, value) => { storage.set(key, value) }, delete: async (key) => { storage.delete(key) } },
    command: async () => 'doubao', publish: (state) => { if (state.status === 'ready' && state.messages.some((message) => message.role === 'assistant')) done(state); if (state.status === 'error') done(state) } })
  try {
    const opened = await manager.open(cwd)
    assert.ok(opened.nativeId)
    assert.ok(opened.configOptions.some((option) => option.id === 'model'))
    await manager.send(opened.id, '只回复 DOUBAO_PLUGIN_OK，不要读取或修改文件，不要执行工具。')
    const final = await completion
    assert.equal(final.status, 'ready', final.error)
    assert.ok(final.messages.some((message) => message.role === 'assistant' && message.text.includes('DOUBAO_PLUGIN_OK')))
    const model = final.configOptions.find((option) => option.id === 'model')!
    await manager.configure(opened.id, 'model', model.currentValue)
    await manager.disconnect(opened.id)
    const resumed = await manager.open(cwd, opened.id)
    assert.equal(resumed.nativeId, opened.nativeId)
    assert.ok(resumed.messages.some((message) => message.text.includes('DOUBAO_PLUGIN_OK')))
    console.log('DOUBAO_LIVE_OK', JSON.stringify({ status: resumed.status, messageCount: resumed.messages.length, options: resumed.configOptions.map((option) => option.id) }))
  } finally { await manager.dispose(); await rm(cwd, { recursive: true, force: true }) }
})

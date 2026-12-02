import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { AcpConnection } from './acp'

for (const holdsPipes of [true, false]) test(`kills a TERM-resistant descendant ${holdsPipes ? 'holding' : 'without'} inherited pipes`, { skip: process.platform === 'win32', timeout: 6000 }, async () => {
  const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-acp.mjs')
  const peer = new AcpConnection({ command: process.execPath, args: [fixture, '--with-helper', ...(!holdsPipes ? ['--helper-no-pipes'] : [])], cwd: tmpdir() })
  try {
    const response = await peer.call('initialize', {})
    const pid = response._meta.helperPid
    assert.equal(typeof pid, 'number')
    process.kill(pid, 0)
    await peer.close()
    if (process.platform === 'linux') {
      let state = ''
      // SIGKILL delivery can race the kernel's final /proc bookkeeping after pipes close.
      const deadline = Date.now() + 500
      do {
        state = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '')
        if (!state || state.slice(state.lastIndexOf(')') + 2).startsWith('Z')) break
        await delay(10)
      } while (Date.now() < deadline)
      assert.ok(!state || state.slice(state.lastIndexOf(')') + 2).startsWith('Z'), `descendant still running: ${state}`)
    } else assert.throws(() => process.kill(pid, 0))
  } finally { await peer.close() }
})

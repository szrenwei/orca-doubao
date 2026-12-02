import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import { fixtureBootstrap, fixtureSession } from './fixtures'

test('keeps the draft when sending fails, then clears it after acceptance', async () => {
  let fail = true
  const host = mockHost({ requests: {
    'doubao.bootstrap': () => fixtureBootstrap(fixtureSession),
    'doubao.send': () => { if (fail) throw new Error('连接失败'); return { ...fixtureSession, status: 'working' as const, updatedAt: 2 } }
  } })
  const view = await mount(panel, { host })
  await view.type({ label: '消息' }, '请检查入口')
  await view.press({ text: '发送' })
  assert.equal(view.valueOf({ label: '消息' }), '请检查入口')
  assert.ok(view.find({ text: '连接失败' }))
  fail = false
  await view.press({ text: '发送' })
  assert.equal(view.find({ label: '消息' })?.props.value, '')
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('routes an approval to its session and ignores older streamed snapshots', async () => {
  let answer: unknown
  const waiting = { ...fixtureSession, status: 'waiting' as const, updatedAt: 10, approvals: [{ id: 'request-1', kind: 'permission' as const, title: '编辑文件', detail: '{}', options: [{ id: 'allow_once', name: 'Allow', kind: 'allow_once' }] }] }
  const view = await mount(panel, { host: mockHost({ requests: {
    'doubao.bootstrap': () => fixtureBootstrap(waiting),
    'doubao.answer': (input) => { answer = input; return { ...waiting, status: 'working' as const, approvals: [], updatedAt: 11 } }
  } }) })
  await view.press({ text: '允许一次' })
  assert.deepEqual(answer, { id: 'demo', requestId: 'request-1', optionId: 'allow_once', reject: false })
  await view.post('doubao.changed', waiting)
  assert.equal(view.find({ text: '允许一次' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('omits untouched optional question fields from the submitted answer', async () => {
  let content: unknown
  const question = { ...fixtureSession, status: 'waiting' as const, approvals: [{ id: 'question-1', kind: 'question' as const, title: '补充信息', detail: '', options: [], schema: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, count: { type: 'integer', minimum: 1 }, choice: { type: 'string', enum: ['a', 'b'] } } } }] }
  const view = await mount(panel, { host: mockHost({ requests: {
    'doubao.bootstrap': () => fixtureBootstrap(question),
    'doubao.answer': (input) => { content = input.content; return { ...question, approvals: [] } }
  } }) })
  await view.type({ label: 'name' }, 'ren')
  await view.press({ text: '提交回答' })
  assert.deepEqual(content, { name: 'ren' })
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

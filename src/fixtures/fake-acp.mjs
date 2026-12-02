import readline from 'node:readline'
import { spawn } from 'node:child_process'

let helper
let helperReady = Promise.resolve()
if (process.argv.includes('--with-helper')) {
  const output = process.argv.includes('--helper-no-pipes') ? 'ignore' : 'inherit'
  helper = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); process.send('ready'); setInterval(() => {}, 1000)"], { stdio: ['ignore', output, output, 'ipc'] })
  helperReady = new Promise((resolve) => helper.once('message', resolve))
}

const config = () => [{ id: 'model', name: 'Model', type: 'select', category: 'model', currentValue: 'default', options: [{ value: 'default', name: '默认模型' }, { value: 'other', name: '另一个模型' }] }]
const modes = { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }, { id: 'plan', name: 'Plan' }] }
const output = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
const update = (content) => output({ method: 'session/update', params: { sessionId: 'native-1', update: content } })
const text = (value, role = 'agent_message_chunk') => update({ sessionUpdate: role, content: { type: 'text', text: value } })
let pendingPrompt
let approvalPrompt
let approvalReply

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  const message = JSON.parse(line)
  const reply = (result) => output({ id: message.id, result })
  if (message.method === 'initialize') {
    await helperReady
    const bytes = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: 1, agentInfo: { name: '测试豆包' }, agentCapabilities: { loadSession: true }, _meta: { helperPid: helper?.pid } } }) + '\n')
    const index = bytes.indexOf(Buffer.from('豆')) + 1
    process.stdout.write(bytes.subarray(0, index))
    await new Promise((resolve) => setImmediate(resolve))
    process.stdout.write(bytes.subarray(index))
  } else if (message.method === 'session/new') reply({ sessionId: 'native-1', configOptions: config(), modes })
  else if (message.method === 'session/load') {
    text('hello', 'user_message_chunk'); text('你好')
    reply({ configOptions: config(), modes })
  } else if (message.method === 'session/prompt') {
    const prompt = message.params.prompt[0].text
    if (prompt === 'crash') { process.exit(1); return }
    if (prompt === 'bad') { process.stdout.write('not-json\n'); return }
    if (prompt === 'wait') { pendingPrompt = message.id; text('正在处理', 'agent_thought_chunk'); return }
    if (prompt === 'approval') {
      approvalPrompt = message.id
      output({ id: 100, method: 'session/request_permission', params: { sessionId: 'native-1', toolCall: { toolCallId: 'edit-1', title: '编辑测试文件', kind: 'edit', rawInput: { path: 'test.txt' } }, options: [{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' }] } })
      return
    }
    text('你好'); reply({ stopReason: 'end_turn' })
  } else if (message.method === 'session/cancel') {
    const id = pendingPrompt ?? approvalPrompt
    pendingPrompt = undefined; approvalPrompt = undefined
    if (id !== undefined) output({ id, result: { stopReason: 'cancelled' } })
  } else if (message.method === 'session/set_mode') {
    update({ sessionUpdate: 'current_mode_update', currentModeId: message.params.modeId }); reply({})
  } else if (message.method === 'session/set_config_option') {
    const options = config(); options[0].currentValue = message.params.value
    update({ sessionUpdate: 'config_option_update', configOptions: options }); reply({ configOptions: options })
  } else if (message.id === 100 && message.result && approvalPrompt !== undefined) {
    approvalReply = message.result
    text(approvalReply.outcome.optionId === 'allow_once' ? '已允许' : '已拒绝')
    output({ id: approvalPrompt, result: { stopReason: 'end_turn' } }); approvalPrompt = undefined
  } else if (message.id !== undefined) output({ id: message.id, error: { code: -32601, message: 'Unknown method' } })
})

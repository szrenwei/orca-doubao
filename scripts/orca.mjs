import { spawnSync } from 'node:child_process'

// Optional path to the matching official CLI JS entry, useful for headless installations
// whose generated daemon CLI does not include plugin-authoring resources.
const entry = process.env.ORCA_PLUGIN_CLI
const command = entry ? process.execPath : 'orca'
const args = [...(entry ? [entry] : []), 'plugin', ...process.argv.slice(2), '.', '--json']
const result = spawnSync(command, args, { stdio: 'inherit', env: process.env, shell: false })
if (result.error) { console.error(result.error.message); process.exitCode = 1 }
else process.exitCode = result.status ?? 1

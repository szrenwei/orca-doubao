import { access, realpath, stat, readFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import type { Launch } from './acp'

async function executable(path: string): Promise<boolean> {
  try { await access(path, constants.X_OK); return (await stat(path)).isFile() }
  catch { return false }
}

/** Prefer the installed native runtime, keeping npm update prompts out of ACP stdin. */
export async function resolveDoubao(command = 'doubao', cwd: string): Promise<Launch> {
  if (!isAbsolute(cwd)) throw new Error('工作目录必须是本机绝对路径。')
  const directory = await realpath(cwd)
  if (!(await stat(directory)).isDirectory()) throw new Error('工作目录不存在或不是文件夹。')
  const home = homedir()
  const paths = command === 'doubao'
    ? [...(process.env.PATH ?? '').split(delimiter), join(home, '.npm-global', 'bin'), join(home, '.local', 'bin')].map((dir) => join(dir, process.platform === 'win32' ? 'doubao.cmd' : 'doubao'))
    : [command]
  let selected = ''
  for (const path of paths) if (isAbsolute(path) && await executable(path)) { selected = path; break }
  let resolved = selected ? await realpath(selected) : ''
  const knownNpmLauncher = resolved.replaceAll('\\', '/').endsWith('/@bytedance-dev/doubao-cli/scripts/run.cjs')
  if (command === 'doubao' || knownNpmLauncher) {
    const data = process.platform === 'win32' ? process.env.LOCALAPPDATA
      : process.platform === 'darwin' ? join(home, 'Library', 'Application Support')
      : process.env.XDG_DATA_HOME || join(home, '.local', 'share')
    if (data) {
      const current = join(data, 'doubao_cli', 'app', 'current')
      const native = join(current, process.platform === 'win32' ? 'doubao.exe' : 'doubao')
      try {
        const manifest = JSON.parse(await readFile(join(current, 'manifest.json'), 'utf8'))
        if (typeof manifest.version === 'string' && await executable(native)) return { command: native, args: ['acp', 'serve'], cwd: directory }
      } catch { /* A custom command or the discovered CLI may still be usable. */ }
    }
  }
  if (!selected) throw new Error('未找到 Doubao CLI。请先安装，或在 Doubao 插件设置中填写可执行文件的绝对路径。')
  if (knownNpmLauncher) throw new Error('Doubao 原生运行时缺失，请修复 CLI 安装后再连接。')
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(resolved)) throw new Error('请将 Doubao 可执行文件设置为原生 doubao.exe 路径。')
  return { command: selected, args: ['acp', 'serve'], cwd: directory }
}

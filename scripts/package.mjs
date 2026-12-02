import { spawnSync } from 'node:child_process'
import { copyFileSync, lstatSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'

const git = (args) => {
  const result = spawnSync('git', args, { encoding: 'utf8', shell: false })
  if (result.status !== 0) throw new Error(result.stderr || 'git 命令失败')
  return result.stdout
}
if (git(['status', '--porcelain']).trim()) throw new Error('请先提交插件变更，再生成发布包。')
const version = JSON.parse(readFileSync('orca-plugin.json', 'utf8')).version
const target = join('dist', 'plugin')
rmSync(target, { recursive: true, force: true })
mkdirSync(target, { recursive: true })
for (const file of git(['ls-files', '-z']).split('\0').filter(Boolean)) {
  if (lstatSync(file).isSymbolicLink()) throw new Error(`发布包不接受符号链接：${file}`)
  mkdirSync(dirname(join(target, file)), { recursive: true })
  copyFileSync(file, join(target, file))
}
const zip = join('dist', `doubao-${version}.zip`)
git(['archive', '--format=zip', '--prefix=doubao/', `--output=${zip}`, 'HEAD'])
console.log(JSON.stringify({ directory: target, archive: zip, version }))

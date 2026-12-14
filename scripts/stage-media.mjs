import { chmod, copyFile, mkdir } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { MediaTools } from '../dist/desktop/engine/media.js'

const tools = new MediaTools()
const status = await tools.info()
if (!status.ready) throw new Error(status.message)
if (process.platform === 'darwin' && !status.livePhoto) throw new Error('缺少实况照片组件，请先运行 npm run build')
const folder = resolve('resources/bin')
await mkdir(folder, { recursive: true })
for (const key of ['ffmpeg', 'ffprobe']) {
  const suffix = process.platform === 'win32' ? '.exe' : ''
  const path = join(folder, key + suffix)
  const detected = tools[key]
  if (!isAbsolute(detected)) {
    const { spawnSync } = await import('node:child_process')
    const found = spawnSync(process.platform === 'win32' ? 'where.exe' : '/usr/bin/which', [detected], { encoding: 'utf8' })
    if (found.status !== 0) throw new Error('无法找到 ' + key)
    await copyFile(found.stdout.trim().split(/\r?\n/)[0], path)
  } else if (resolve(detected) !== path) {
    await copyFile(detected, path)
  }
  if (!suffix) await chmod(path, 0o755)
}
console.log('已准备本平台的 FFmpeg 与 ffprobe')

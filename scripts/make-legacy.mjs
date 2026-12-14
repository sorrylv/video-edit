import { packager } from '@electron/packager'
import { MakerDMG } from '@electron-forge/maker-dmg'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

if (process.platform !== 'darwin') throw new Error('macOS 兼容包须在 macOS 上构建')

const require = createRequire(import.meta.url)
const pkg = require('../package.json')
const { packagerConfig } = require('../forge.config.cjs')
const out = resolve('out/legacy')
const [dir] = await packager({
  ...packagerConfig,
  dir: process.cwd(),
  out,
  overwrite: true,
  platform: 'darwin',
  arch: process.arch,
  electronVersion: '37.10.3',
})
const maker = new MakerDMG({ name: 'Remix-Workbench-macOS11-12' })
const results = await maker.make({
  dir, makeDir: resolve(out, 'make'), appName: pkg.productName,
  packageJSON: pkg, targetArch: process.arch,
})
for (const path of results) console.log(path)

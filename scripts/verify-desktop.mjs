import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { app } from 'electron'
import { MediaTools } from '../dist/desktop/engine/media.js'

const root = mkdtempSync(join(tmpdir(), 'remix-desktop-'))
process.env.REMIX_DATA_DIR = join(root, 'workspace')
app.setPath('userData', root)
app.disableHardwareAcceleration()
let failed = false
const watchdog = setTimeout(() => { console.error('桌面测试超时'); failed = true; app.quit() }, 30000)
app.once('will-quit', event => {
  clearTimeout(watchdog)
  rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  if (failed) {
    event.preventDefault()
    app.exit(1)
  }
})
app.once('browser-window-created', (_event, win) => {
  win.show = () => {}
  win.webContents.once('did-finish-load', async () => {
    const evaluate = (fn, ...args) => win.webContents.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')')
    const click = label => evaluate(name => {
      const button = [...document.querySelectorAll('button')].find(node => !node.disabled && node.textContent.trim() === name)
      button?.click()
      return !!button
    }, label)
    const fill = (selector, value) => evaluate((query, next) => {
      const input = document.querySelector(query)
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, next)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }, selector, value)
    try {
      while (!await click('编辑模板')) await delay(60)
      for (const dirty of [false, true]) {
        const seed = dirty ? '0989' : '998'
        await evaluate(() => document.querySelector('.preview-controls summary').click())
        await fill('.preview-controls input', seed)
        await evaluate(() => document.querySelector('.preview-controls summary').click())
        if (dirty) {
          await evaluate(() => document.querySelector('button[aria-label="重命名模板"]').click())
          await fill('.builder-toolbar input', '回归模板')
        }
        assert(await click(dirty ? '保存并批量生成' : '批量生成'))
        while (!await evaluate(() => !!document.querySelector('dialog[open]'))) await delay(60)
        assert(await evaluate(() => !document.querySelector('dialog[open] details').open))
        await evaluate(() => document.querySelector('dialog[open] details summary').click())
        assert.equal(await evaluate(() => document.querySelector('dialog[open] input[required]:not([type])').value), seed)
        assert(await click('关闭'))
      }
      console.log('已保存模板及保存并批量生成路径均保留预览种子')

      assert(await evaluate(() => document.querySelector('.quick-settings')?.textContent.includes('当前允许 10–15 秒')))
      assert(await click('30 秒'))
      const quickTime = '.quick-settings input[type="number"]'
      assert.equal(await evaluate(selector => document.querySelector(selector).value, quickTime), '30')
      await fill(quickTime, '3.5')
      assert(await click('保留原声'))
      assert(await click('居中裁切，铺满画面'))
      assert(await click('分镜与画布'))
      assert.deepEqual(await evaluate(() => Array.from(document.querySelectorAll('.editing select'), field => field.value)),
        ['auto', '', 'custom', 'local', 'cover', '30'])
      assert.equal(await evaluate(() => document.querySelector('.editing input[type="number"]').value), '3.5')
      assert(await click('声音与包装'))
      assert.equal(await evaluate(() => document.querySelector('.editing select').value), 'source')
      console.log('常用设置的时长、声音、裁切与详细设置同步通过')
      const changeAudio = mode => evaluate(value => {
        const select = document.querySelector('.editing select')
        select.value = value
        select.dispatchEvent(new Event('change', { bubbles: true }))
      }, mode)
      await changeAudio('music')
      assert(await evaluate(() => document.querySelector('.editing .error-note')?.textContent.includes('背景音乐池')))
      assert(await evaluate(() => document.querySelector('.preview-controls button').disabled))
      assert(await click('分镜与画布'))
      assert(await click('配置背景音乐'))
      assert(await evaluate(() => document.querySelector('.editing .error-note')?.textContent.includes('背景音乐池')))
      assert(await click('保存版本'))

      assert(await click('渲染队列'))
      assert(await click('新建批次'))
      while (!await evaluate(() => document.querySelector('dialog[open] .error-note')?.textContent.includes('背景音乐池'))) await delay(60)
      assert(await click('关闭'))
      assert(await click('模板编辑'))
      await changeAudio('source')
      assert(await click('保存并批量生成'))
      while (!await evaluate(() => !!document.querySelector('dialog[open]'))) await delay(60)
      assert.equal(await evaluate(() => document.querySelector('dialog[open] .error-note')?.textContent), undefined)
      console.log('无音乐池的模板提前提示，切换原声后可继续建批次')
      assert(await click('关闭'))

      const video = join(root, '分离.mov')
      await new MediaTools().ff(['-f', 'lavfi', '-i', 'color=blue:s=160x240:r=30:d=1',
        '-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=1', '-c:v', 'libx264', '-c:a', 'pcm_s16le', video])
      const result = await evaluate(path => window.workbench.call('import', { paths: [path] }), video)
      assert.deepEqual(result.errors, [])
      assert(await click('素材库'))
      assert(await click('拆分素材'))
      const cards = () => evaluate(() => [...document.querySelectorAll('.part strong')].map(el => el.textContent))
      while (!(await cards()).length) await delay(60)
      assert.deepEqual(await cards(), ['镜头 001'])
      assert(await click('模板编辑'))
      assert(await click('常用设置'))
      assert(await click('改为 1 秒'))
      assert.equal(await evaluate(selector => document.querySelector(selector).value, quickTime), '1')
      assert(await click('预览整条'))
      while (!await evaluate(() => !!document.querySelector('.clip-strip button'))) await delay(60)
      const preview = () => evaluate(() => document.querySelector('.preview-video').src)
      const first = await preview()
      assert(await click('换一版'))
      while (!await evaluate(() => document.querySelector('.preview-controls input').value !== '0989')) await delay(60)
      assert.equal(await preview(), first)
      assert(await evaluate(() => document.querySelector('.resolved-preview [role="status"]')?.textContent.includes('与上次相同')))
      assert(await click('静音'))
      assert(await evaluate(() => !document.querySelector('.clip-strip')))
      assert(await evaluate(() => document.querySelector('.resolved-preview').textContent.includes('重新预览')))
      console.log('素材时长建议、整条预览、换一版和设置变更提示通过')
      assert(await click('素材库'))
      assert(await click('全选'))
      const switchTo = name => evaluate(label => {
        document.querySelector('.material-tools button[aria-label="' + label + '"]').click()
      }, name)
      await switchTo('音频')
      assert.deepEqual(await cards(), ['原声 001', '完整原声 · 音轨 1'])
      assert.equal(await evaluate(() => document.querySelectorAll('.part input:checked').length), 0)
      assert(await evaluate(() => !!document.querySelector('.inspector audio')))
      await switchTo('视频')
      assert(await click('删除此项'))
      assert(await click('确认移入回收站'))
      while ((await cards()).length) await delay(60)
      await switchTo('音频')
      assert.equal((await cards()).length, 2)
      assert(await click('回收站'))
      assert.deepEqual(await cards(), ['镜头 001'])
      assert(await click('恢复此项'))
      assert(await click('确认恢复'))
      while ((await cards()).length) await delay(60)
      if (process.platform === 'darwin') {
        assert(await click('拆分素材'))
        assert(await click('全选'))
        assert(await click('生成实况照片（1）'))
        assert.equal(await evaluate(() => document.querySelectorAll('.photos input:checked').length), 1)
        assert(await click('生成实况照片（1 张）'))
        while (!await evaluate(() => !!document.querySelector('.photo-result'))) await delay(60)
        assert.match(await evaluate(() => document.querySelector('.photo-result').textContent), /成功 1 张 · 失败 0 张/)
        console.log('拆分素材带入实况照片并直接生成通过')
      }
      assert(await click('手动生成'))
      await evaluate(() => document.querySelector('button[aria-label="添加镜头 001"]').click())
      assert.equal(await evaluate(() => document.querySelectorAll('.bar.video').length), 1)
      assert.equal(await evaluate(() => document.querySelectorAll('.bar.source').length), 0)
      assert(await click('关联原声'))
      assert.equal(await evaluate(() => document.querySelectorAll('.bar.source').length), 1)
      console.log('拆分音视频独立展示、选择、回收及手动按需关联原声通过')
    } catch (error) {
      console.error(error)
      failed = true
    } finally {
      app.quit()
    }
  })
})
await import('../dist/desktop/electron/main.js')

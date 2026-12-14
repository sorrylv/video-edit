import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, shell, utilityProcess, type IpcMainInvokeEvent } from 'electron'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'
import type { CallArg, CallResult, EngineMethod } from '../shared/model.js'

const base = dirname(fileURLToPath(import.meta.url))
const product = '混剪工作台'
const mediaScheme = 'workbench-media'
const uiFile = join(base, '../../ui/index.html')
const assetKinds = new Set(['asset', 'thumb', 'track', 'shotthumb', 'shotvideo', 'shotsound', 'aligned', 'preview', 'video', 'cover'])

protocol.registerSchemesAsPrivileged([{
  scheme: mediaScheme,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
}])

let window: BrowserWindow | undefined
let engine: EngineClient | undefined
let exitAuthorized = false
let closing = false

class EngineClient {
  private readonly worker: Electron.UtilityProcess
  private readonly awaiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  private counter = 0

  constructor() {
    this.worker = utilityProcess.fork(join(base, 'worker.js'),
      [process.env.REMIX_DATA_DIR || join(app.getPath('userData'), 'workbench'), process.resourcesPath],
      { serviceName: 'Remix media engine' })
    this.worker.on('message', message => {
      if (message.type === 'change' || message.type === 'ready') {
        if (window && !window.isDestroyed()) window.webContents.send('workspace:change')
      }
      if (message.type !== 'response') return
      const waiting = this.awaiting.get(message.id)
      if (!waiting) return
      this.awaiting.delete(message.id)
      if (message.error) waiting.reject(new Error(message.error))
      else waiting.resolve(message.value)
    })
    this.worker.on('exit', code => {
      for (const pending of this.awaiting.values()) pending.reject(new Error('本地引擎已停止（' + code + '）'))
      this.awaiting.clear()
      if (engine === this) engine = undefined
    })
  }

  private request(method: EngineMethod | 'shutdown', argument: unknown) {
    const id = ++this.counter
    return new Promise<unknown>((resolve, reject) => {
      this.awaiting.set(id, { resolve, reject })
      this.worker.postMessage({ id, method, argument })
    })
  }

  call<K extends EngineMethod>(method: K, argument: CallArg<K>) {
    return this.request(method, argument) as Promise<CallResult<K>>
  }

  async stop() {
    let timer: NodeJS.Timeout | undefined
    try {
      await Promise.race([this.request('shutdown', null), new Promise(resolve => { timer = setTimeout(resolve, 3500) })])
    } finally {
      clearTimeout(timer)
      this.worker.kill()
    }
  }
}

function worker() {
  engine ??= new EngineClient()
  return engine
}

function authorized(event: IpcMainInvokeEvent) {
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
    throw new Error('窗口权限无效')
  }
  return window
}

const extensions = ['mp4', 'mov', 'mkv', 'm4v', 'webm', 'jpg', 'jpeg', 'png', 'webp', 'mp3', 'wav', 'aac', 'flac', 'm4a', 'mka', 'ogg']
const fileTypes = [{ name: '视频、图片和音频', extensions }]

function installHandlers() {
  ipcMain.handle('workspace:call', (event, method: EngineMethod, argument: CallArg<EngineMethod>) => {
    authorized(event)
    if (method === 'mediaPath') throw new Error('请通过媒体预览访问文件')
    return worker().call(method, argument)
  })
  ipcMain.handle('workspace:files', async event => {
    const result = await dialog.showOpenDialog(authorized(event), { properties: ['openFile', 'multiSelections'], filters: fileTypes })
    return result.canceled ? [] : result.filePaths
  })
  ipcMain.handle('workspace:directory', async event => {
    const result = await dialog.showOpenDialog(authorized(event), { properties: ['openDirectory', 'createDirectory'] })
    return result.canceled ? null : result.filePaths[0]
  })
  ipcMain.handle('workspace:open', async (event, kind: string) => {
    const result = await dialog.showOpenDialog(authorized(event), {
      properties: ['openFile'],
      filters: kind === 'media' ? fileTypes : [{ name: '工作台配置', extensions: ['json'] }],
    })
    return result.canceled ? null : result.filePaths[0]
  })
  ipcMain.handle('workspace:save', async (event, kind: string, name: string) => {
    const suffix = kind === 'shot' ? 'mp4' : 'json'
    const stem = String(name).replace(/[\\/:"*?<>|]/g, '-').slice(0, 90) || '导出'
    const result = await dialog.showSaveDialog(authorized(event), {
      defaultPath: stem + '.' + suffix, filters: [{ name: kind === 'shot' ? '视频' : '工作台配置', extensions: [suffix] }],
    })
    return result.canceled ? null : (result.filePath ?? null)
  })
  ipcMain.handle('workspace:reveal', async (event, kind: string, id: string) => {
    authorized(event)
    if (!['job', 'video', 'cover', 'manifest', 'track', 'split', 'livePhotos'].includes(kind)) throw new Error('无法打开该资源')
    const file = kind === 'livePhotos' ? await worker().call('livePhotoDirectory', null)
      : await worker().call('mediaPath', { kind: kind === 'track' ? 'trackFile' : kind, id })
    if (!file) throw new Error('文件不存在')
    if (kind === 'job' || kind === 'split' || kind === 'livePhotos') {
      const error = await shell.openPath(file)
      if (error) throw new Error(error)
    } else shell.showItemInFolder(file)
  })
}

function mountMedia() {
  const MIME: Record<string, string> = {
    '.mp4': 'video/mp4', '.png': 'image/png', '.jpg': 'image/jpeg', '.wav': 'audio/wav',
  }
  protocol.handle(mediaScheme, async request => {
    try {
      const url = new URL(request.url)
      const kind = url.hostname
      const id = url.pathname.slice(1)
      if (!assetKinds.has(kind) || !/^[a-zA-Z0-9-]{1,100}$/.test(id)) return new Response(null, { status: 404 })
      const path = await worker().call('mediaPath', { kind, id })
      if (!path) return new Response(null, { status: 404 })
      const size = (await stat(path)).size
      const headers = new Headers({ 'Content-Type': MIME[extname(path)] ?? 'application/octet-stream', 'Accept-Ranges': 'bytes' })
      const requested = request.headers.get('range')
      const range = requested && /^bytes=(\d*)-(\d*)$/.exec(requested)
      if (requested && !range) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } })
      const start = range ? (range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))) : 0
      const end = range?.[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1
      if (end < start || start >= size) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } })
      headers.set('Content-Length', String(end - start + 1))
      if (range) headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + size)
      const body = request.method === 'HEAD' ? null : Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream
      return new Response(body, { status: range ? 206 : 200, headers })
    } catch {
      return new Response(null, { status: 404 })
    }
  })
}

async function openWindow() {
  if (window) { window.focus(); return }
  window = new BrowserWindow({
    title: product, width: 1440, height: 930, minWidth: 750, minHeight: 570, backgroundColor: '#f3f7f8',
    show: false,
    webPreferences: { preload: join(base, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.once('ready-to-show', () => window?.show())
  window.on('closed', () => { window = undefined })
  await window.loadFile(uiFile)
}

const fromInstaller = process.platform === 'win32' && createRequire(import.meta.url)('electron-squirrel-startup')
if (fromInstaller || (!process.env.REMIX_DATA_DIR && !app.requestSingleInstanceLock())) app.quit()
else {
  app.setName(product)
  app.on('second-instance', () => { if (window?.isMinimized()) window.restore(); window?.focus() })
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
      { label: '编辑', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
      { label: '窗口', submenu: [{ role: 'minimize' }, { role: 'close' }] },
    ]))
    installHandlers()
    mountMedia()
    worker()
    await openWindow()
    app.on('activate', () => { void openWindow() })
  }).catch(error => { dialog.showErrorBox('无法启动工作台', String(error)); app.quit() })
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
  app.on('before-quit', event => {
    if (exitAuthorized || !engine) return
    event.preventDefault()
    if (closing) return
    closing = true
    void engine.stop().catch(() => {}).finally(() => { exitAuthorized = true; app.quit() })
  })
}

import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { WorkbenchBridge } from '../shared/model.js'

const api: WorkbenchBridge = {
  call: (method, argument) => ipcRenderer.invoke('workspace:call', method, argument),
  chooseFiles: () => ipcRenderer.invoke('workspace:files'),
  chooseDirectory: () => ipcRenderer.invoke('workspace:directory'),
  chooseOpen: kind => ipcRenderer.invoke('workspace:open', kind),
  chooseSave: (kind, name) => ipcRenderer.invoke('workspace:save', kind, name),
  drop: (files, single) => {
    const paths = files.map(file => webUtils.getPathForFile(file)).filter(Boolean)
    return ipcRenderer.invoke('workspace:call', 'import', { paths, single })
  },
  reveal: (kind, id) => ipcRenderer.invoke('workspace:reveal', kind, id),
  onChange: listener => {
    const cb = () => listener()
    ipcRenderer.on('workspace:change', cb)
    return () => ipcRenderer.removeListener('workspace:change', cb)
  },
}
contextBridge.exposeInMainWorld('workbench', api)

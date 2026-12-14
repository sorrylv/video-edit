import type { CallArg, EngineMethod } from '../shared/model.js'
import { readableError } from '../engine/media.js'
import { WorkspaceEngine } from '../engine/workspace.js'

const port = process.parentPort
if (!port) throw new Error('缺少工作进程消息端口')

const [base, resources] = process.argv.slice(2)
const engine = new WorkspaceEngine(base, resources, () => port.postMessage({ type: 'change' }))
const ready = engine.initialize()
ready.then(
  () => port.postMessage({ type: 'ready' }),
  error => port.postMessage({ type: 'failure', error: readableError(error) }),
)

port.on('message', async event => {
  const message = event.data as { id: number; method: EngineMethod | 'shutdown'; argument: CallArg<EngineMethod> }
  try {
    await ready
    if (message.method === 'shutdown') {
      await engine.shutdown()
      port.postMessage({ type: 'response', id: message.id })
      return
    }
    const value = await engine.dispatch(message.method, message.argument)
    port.postMessage({ type: 'response', id: message.id, value })
  } catch (error) {
    port.postMessage({ type: 'response', id: message.id, error: readableError(error) })
  }
})

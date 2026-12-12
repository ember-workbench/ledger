// Starts the Node demo server: `pnpm start`, or PORT=4000 pnpm start. The store is in memory, so
// a restart starts with no accounts.
import { createServer } from 'node:http'
import { sendWebResponse, toWebRequest } from '@scribe-ts/server'
import { DemoServer } from './server.js'

const port = Number(process.env['PORT'] ?? 4000)
const demo = new DemoServer()
demo.start()

createServer(async (req, res) => {
  try {
    await sendWebResponse(res, await demo.fetch(await toWebRequest(req, req.url ?? '/')))
  } catch (error) {
    console.error(error)
    res.statusCode = 500
    res.end()
  }
}).listen(port, () => console.log(`The Node demo server is at http://localhost:${port}`))

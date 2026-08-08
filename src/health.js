import http from 'node:http'

export function createHealthServer({ port, whatsapp, db, logger }) {
  const server = http.createServer((request, response) => {
    if (request.method !== 'GET' || request.url !== '/health') {
      response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify({ error: 'not_found' }))
      return
    }
    let databaseOk = false
    try {
      databaseOk = db.ping()
    } catch (error) {
      logger.error({ err: error }, 'Health check database gagal')
    }
    const whatsappStatus = whatsapp.getStatus()
    const ok = databaseOk && whatsappStatus === 'connected'
    response.writeHead(ok ? 200 : 503, { 'content-type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify({
      status: ok ? 'ok' : 'degraded',
      whatsapp: whatsappStatus,
      database: databaseOk ? 'ok' : 'error',
      uptimeSeconds: Math.floor(process.uptime()),
    }))
  })

  return {
    start() {
      return new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, '0.0.0.0', () => {
          server.off('error', reject)
          resolve()
        })
      })
    },
    stop() {
      return new Promise((resolve) => {
        if (!server.listening) return resolve()
        server.close(() => resolve())
        server.closeAllConnections()
      })
    },
    address() {
      return server.address()
    },
  }
}

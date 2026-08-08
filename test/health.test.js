import test from 'node:test'
import assert from 'node:assert/strict'
import { createHealthServer } from '../src/health.js'

test('health check tidak mengekspos data keuangan dan tetap bekerja', async (t) => {
  const health = createHealthServer({ port: 0, whatsapp: { getStatus: () => 'connected' }, db: { ping: () => true }, logger: { error() {} } })
  await health.start(); t.after(() => health.stop())
  const response = await globalThis.fetch(`http://127.0.0.1:${health.address().port}/health`); const body = await response.json()
  assert.equal(response.status, 200); assert.equal(body.status, 'ok'); assert.deepEqual(Object.keys(body).sort(), ['database', 'status', 'uptimeSeconds', 'whatsapp'])
})

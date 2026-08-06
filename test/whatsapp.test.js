import test from 'node:test'
import assert from 'node:assert/strict'
import { reconnectDelayForAttempt, summarizeLastDisconnect } from '../src/whatsapp.js'

test('backoff reconnect mengikuti 30 detik sampai maksimal 10 menit', () => {
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6, 10].map(reconnectDelayForAttempt),
    [30_000, 60_000, 120_000, 300_000, 600_000, 600_000, 600_000],
  )
})

test('ringkasan lastDisconnect hanya mengambil field troubleshooting aman', () => {
  const summary = summarizeLastDisconnect({
    date: new Date('2026-08-06T00:00:00.000Z'),
    error: {
      name: 'Error',
      message: 'QR refs attempts ended',
      output: { statusCode: 408, payload: { statusCode: 408, error: 'Request Time-out', secret: 'jangan-log' } },
      data: { reason: 'timeout', credentials: 'jangan-log' },
    },
  })
  assert.equal(summary.statusCode, 408)
  assert.equal(summary.payload.secret, undefined)
  assert.equal(summary.data.credentials, undefined)
  assert.equal(summary.errorMessage, 'QR refs attempts ended')
})

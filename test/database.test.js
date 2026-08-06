import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { openDatabase } from '../src/database.js'
import { createCommandHandler } from '../src/commands.js'

function fixture(t, name = 'expenses.db') {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'expense-bot-'))
  const db = openDatabase(path.join(directory, name))
  t.after(() => {
    db.close()
    fs.rmSync(directory, { recursive: true, force: true })
  })
  return db
}

function transaction(overrides = {}) {
  return {
    messageId: 'msg-1', senderJid: '6281234567890@s.whatsapp.net', senderNumber: '6281234567890', senderName: 'Ayah',
    description: 'Makan siang', amount: 25_000, category: 'Makanan & Minuman',
    transactionDate: '2026-08-06T12:30:00+07:00', rawMessage: 'makan siang 25rb', createdAt: '2026-08-06T05:30:00.000Z',
    ...overrides,
  }
}

test('insert transaksi dan duplicate message_id idempotent', (t) => {
  const db = fixture(t)
  assert.equal(db.insertTransaction(transaction()).inserted, true)
  assert.equal(db.insertTransaction(transaction()).inserted, false)
  assert.equal(db.countActive(), 1)
})

test('rekap harian dan bulanan', (t) => {
  const db = fixture(t)
  db.insertTransaction(transaction())
  db.insertTransaction(transaction({ messageId: 'msg-2', amount: 50_000, category: 'Transportasi', transactionDate: '2026-08-06T15:00:00+07:00' }))
  db.insertTransaction(transaction({ messageId: 'msg-3', amount: 100_000, transactionDate: '2026-07-31T10:00:00+07:00' }))
  const daily = db.getSummary('2026-08-06T00:00:00+07:00', '2026-08-07T00:00:00+07:00')
  const monthly = db.getSummary('2026-08-01T00:00:00+07:00', '2026-09-01T00:00:00+07:00')
  assert.equal(daily.total, 75_000)
  assert.equal(daily.count, 2)
  assert.equal(monthly.total, 75_000)
  assert.equal(monthly.categories.length, 2)
})

test('soft delete hanya untuk pemilik transaksi', (t) => {
  const db = fixture(t)
  const inserted = db.insertTransaction(transaction()).transaction
  assert.equal(db.softDeleteOwned(inserted.id, '6289999999999', '2026-08-06T13:00:00+07:00'), false)
  assert.equal(db.countActive(), 1)
  assert.equal(db.softDeleteOwned(inserted.id, '6281234567890', '2026-08-06T13:00:00+07:00'), true)
  assert.equal(db.countActive(), 0)
})

test('command hapus memerlukan pemilik, id tepat, dan konfirmasi aktif', async (t) => {
  const db = fixture(t)
  const inserted = db.insertTransaction(transaction()).transaction
  let now = new Date('2026-08-06T06:00:00.000Z')
  const handler = createCommandHandler({ db, clock: () => now })
  const owner = { number: '6281234567890', name: 'Ayah' }
  const other = { number: '6289876543210', name: 'Ibu' }
  assert.match(await handler('hapus terakhir', owner), new RegExp(`konfirmasi hapus ${inserted.id}`))
  assert.match(await handler(`konfirmasi hapus ${inserted.id}`, other), /Tidak ada permintaan/u)
  now = new Date('2026-08-06T06:06:00.000Z')
  assert.match(await handler(`konfirmasi hapus ${inserted.id}`, owner), /kedaluwarsa/u)
  assert.equal(db.countActive(), 1)
  await handler('hapus terakhir', owner)
  assert.match(await handler(`konfirmasi hapus ${inserted.id}`, owner), /berhasil dihapus/u)
  assert.equal(db.countActive(), 0)
})

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { openDatabase } from '../src/database.js'
import { createMessageHandler } from '../src/message-handler.js'

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'handler-v2-')); const db = openDatabase(path.join(directory, 'test.db'), { skipBackup: true })
  t.after(() => { db.close(); fs.rmSync(directory, { recursive: true, force: true }) }); return db
}

function setup(t, allowed = '6281234567890') {
  const db = fixture(t); const sent = []
  const socket = { signalRepository: { lidMapping: { getPNForLID: async () => '6281234567890@s.whatsapp.net' } }, sendMessage: async (...args) => { sent.push(args) } }
  const config = { allowedNumbers: new Set([allowed]), familyNames: new Map([[allowed, 'Ayah']]), maxExpenseAmount: 1_000_000_000,
    defaultAccount: 'Tidak Ditentukan', backdateLimitDays: 90, timezone: 'Asia/Jakarta' }
  const logger = { info() {}, warn() {}, error() {} }
  const handler = createMessageHandler({ db, config, logger, handleCommand: async () => null, startedAt: Date.now() - 1000 })
  return { db, sent, socket, handler }
}

function message(id, text, remoteJid = '6281234567890@s.whatsapp.net') {
  return { key: { id, remoteJid, fromMe: false }, messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: text }, pushName: 'Nama WA' }
}

test('message handler mencatat pemasukan 5jt dan akun eksplisit', async (t) => {
  const { db, sent, socket, handler } = setup(t)
  await handler(socket, message('income-1', 'pemasukan gaji 5jt via bca'))
  const item = db.getRecent(1)[0]; assert.equal(item.transaction_type, 'income'); assert.equal(item.amount, 5_000_000); assert.equal(item.category, 'Gaji'); assert.equal(item.account, 'BCA')
  assert.match(sent[0][1].text, /Pemasukan berhasil dicatat/u)
})

test('message handler mendukung LID mapping, tanggal kemarin, dan allowed numbers', async (t) => {
  const { db, socket, handler } = setup(t)
  await handler(socket, message('lid-1', 'kemarin makan 35rb via cash', '123456789@lid'))
  const item = db.getRecent(1)[0]; assert.equal(item.sender_number, '6281234567890'); assert.equal(item.account, 'Cash')
  assert.ok(Date.now() - new Date(item.transaction_date).getTime() >= 12 * 60 * 60 * 1000)
})

test('nomor di luar allowed list diabaikan', async (t) => {
  const { db, sent, socket, handler } = setup(t)
  await handler(socket, message('blocked-1', 'makan 25rb', '6289999999999@s.whatsapp.net'))
  assert.equal(db.countActive(), 0); assert.equal(sent.length, 0)
})

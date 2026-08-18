import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { URL } from 'node:url'
import { createCommandHandler } from '../src/commands.js'
import { loadConfig } from '../src/config.js'
import { createDashboardServer, queryDashboardTransactions, timingSafeTextEqual } from '../src/dashboard.js'
import { openDatabase } from '../src/database.js'
import { detectDuplicate, descriptionSimilarity } from '../src/duplicate-detector.js'
import { createMediaStore, normalizeMediaMime, sha256, sniffMime } from '../src/media.js'
import { createMultimodalProcessor } from '../src/multimodal.js'
import { parseFinancialNotification } from '../src/notification-parser.js'
import { createProcessingQueue } from '../src/processing-queue.js'
import { classifyImageText, parseReceipt } from '../src/receipt-parser.js'
import { parseStatementText } from '../src/statement-parser.js'
import { parseTranscript } from '../src/transcript-parser.js'

const OWNER = { number: '6281234567890', jid: '6281234567890@s.whatsapp.net', name: 'Ayah', messageId: 'command' }
const OTHER = { number: '6289876543210', jid: '6289876543210@s.whatsapp.net', name: 'Ibu', messageId: 'other' }
const NOW = new Date('2026-08-18T12:00:00+07:00')
const fetch = globalThis.fetch

function fixture(t, overrides = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-v5-')); const db = openDatabase(path.join(directory, 'expenses.db'), { skipBackup: true })
  const mediaTempDir = path.join(directory, 'media-temp'); const mediaArchiveDir = path.join(directory, 'media'); fs.mkdirSync(mediaTempDir); fs.mkdirSync(mediaArchiveDir)
  const config = { timezone: 'Asia/Jakarta', maxExpenseAmount: 1_000_000_000, defaultAccount: 'Tidak Ditentukan', duplicateWindowMinutes: 1440,
    inboxRetentionDays: 30, receiptItemTolerance: 1000, maxImageSizeBytes: 10_000, maxAudioSizeBytes: 20_000, mediaStorageEnabled: false,
    mediaTempDir, mediaArchiveDir, mediaRetentionHours: 24, dashboardEnabled: true, dashboardBind: '127.0.0.1', dashboardPort: 0,
    dashboardUsername: 'admin', dashboardPassword: 'secret', dashboardPageSize: 50, projectionMinDays: 5, adminNumbers: new Set([OWNER.number]),
    ocrEnabled: true, sttEnabled: true, accountBalanceWarningEnabled: true, ...overrides }
  t.after(() => { db.close(); fs.rmSync(directory, { recursive: true, force: true }) })
  return { db, directory, config }
}

function transaction(overrides = {}) {
  return { messageId: `m-${crypto.randomUUID()}`, senderJid: OWNER.jid, senderNumber: OWNER.number, senderName: OWNER.name,
    description: 'Alfamart', merchant: 'Alfamart', amount: 187_500, category: 'Kebutuhan Rumah Tangga', transactionDate: '2026-08-18T12:00:00+07:00',
    rawMessage: null, createdAt: NOW.toISOString(), transactionType: 'expense', account: 'Tidak Ditentukan', ...overrides }
}

const receipt = `ALFAMART\n18/08/2026 10:45\nSabun 32.000\nSusu 48.000\nSUBTOTAL 180.000\nPPN 7.500\nGRAND TOTAL Rp187.500\nTUNAI 200.000\nKEMBALIAN 12.500`

test('receipt: parse total', () => assert.equal(parseReceipt(receipt).total, 187_500))
test('receipt: grand total dipilih atas subtotal', () => assert.deepEqual(parseReceipt(receipt).totalCandidates, [187_500]))
test('receipt: kembalian diabaikan', () => assert.notEqual(parseReceipt(receipt).total, 12_500))
test('receipt: beberapa total menjadi ambiguity', () => { const x = parseReceipt('TOKO\nTOTAL 10.000\nTOTAL 20.000'); assert.equal(x.total, null); assert.equal(x.totalCandidates.length, 2) })
test('receipt: merchant terdeteksi', () => assert.equal(parseReceipt(receipt).merchant, 'ALFAMART'))
test('receipt: merchant minimarket dikategorikan rumah tangga', () => assert.equal(parseReceipt(receipt).category, 'Kebutuhan Rumah Tangga'))
test('receipt: tanggal terdeteksi', () => assert.equal(parseReceipt(receipt).date, '2026-08-18'))
test('receipt: tanpa total perlu review', () => assert.equal(parseReceipt('TOKO MAJU\nSABUN').needsReview, true))
test('receipt: item extraction best effort', () => assert.ok(parseReceipt(receipt).items.some((item) => item.amount === 32_000)))

for (const [name, text, expected] of [
  ['receipt heuristic', 'CASHIER\nQTY ITEM\nTOTAL 10.000', 'receipt'],
  ['bank screenshot heuristic', 'Transfer berhasil\nrekening penerima\nRp10.000', 'screenshot'],
  ['unknown image fallback', 'foto biasa tanpa indikator', 'unknown'],
]) test(`image: ${name}`, () => assert.equal(classifyImageText(text), expected))

test('voice: transcript angka Bahasa Indonesia', () => assert.equal(parseTranscript('Tadi makan siang tiga puluh lima ribu pakai BCA').amount, 35_000))
test('voice: expense preview data', () => { const x = parseTranscript('makan siang 35rb pakai BCA'); assert.equal(x.transactionType, 'expense'); assert.equal(x.account, 'BCA') })
test('voice: income preview data', () => assert.equal(parseTranscript('pemasukan bonus 750rb via BCA').transactionType, 'income'))
test('voice: akun dinormalisasi', () => assert.equal(parseTranscript('makan 35rb pakai gopay').account, 'GoPay'))
test('voice: transcript invalid tidak menjadi transaksi', () => assert.equal(parseTranscript('halo semuanya').ok, false))

test('notification: debit generic', () => { const x = parseFinancialNotification('Transaksi Debit Rp75.000 berhasil di merchant STARBUCKS 18/08/2026 10:45'); assert.equal(x.transactionType, 'expense'); assert.equal(x.amount, 75_000) })
test('notification: credit generic', () => assert.equal(parseFinancialNotification('Dana masuk Rp500.000 dari Budi 18/08/2026').transactionType, 'income'))
test('notification: transfer', () => assert.equal(parseFinancialNotification('Transfer berhasil Rp500.000 ke BUDI 18/08/2026').transactionType, 'transfer'))
test('notification: ambiguous masuk review', () => assert.equal(parseFinancialNotification('Debit dan kredit Rp50.000').ambiguous, true))
test('notification: reference extraction', () => assert.equal(parseFinancialNotification('Pembayaran Rp10.000 nomor referensi ABCD-1234').reference, 'ABCD-1234'))
test('notification: e-wallet memakai nama akun canonical', () => assert.equal(parseFinancialNotification('Pembayaran GoPay Rp20.000').account, 'GoPay'))
test('notification: chat pengeluaran biasa tidak diambil alih', () => assert.equal(parseFinancialNotification('bayar listrik 350rb').detected, false))

test('statement: debit row', () => assert.equal(parseStatementText('18/08 ALFAMART -187500', { year: 2026 })[0].transactionType, 'expense'))
test('statement: credit row', () => assert.equal(parseStatementText('18/08 TRANSFER MASUK +500000', { year: 2026 })[0].transactionType, 'income'))
test('statement: multiple rows', () => assert.equal(parseStatementText('18/08 ALFAMART -187500\n18/08 MASUK +500000\n17/08 SPBU -50000', { year: 2026 }).length, 3))
test('statement: malformed row diabaikan', () => assert.equal(parseStatementText('bukan statement').length, 0))

test('duplicate: same message id exact', (t) => { const { db } = fixture(t); const saved = db.insertTransaction({ ...transaction({ sourceType: 'manual', sourceMessageId: 'source-1' }) }).transaction; assert.equal(detectDuplicate(db, { sourceMessageId: 'source-1' }).transaction.id, saved.id) })
test('duplicate: same source hash exact', (t) => { const { db } = fixture(t); db.insertTransaction(transaction({ sourceType: 'receipt', sourceHash: 'abc' })); assert.equal(detectDuplicate(db, { sourceHash: 'abc' }).level, 'exact') })
test('duplicate: same external reference exact', (t) => { const { db } = fixture(t); db.insertTransaction(transaction({ sourceType: 'bank_notification', externalReference: 'REF-1' })); assert.equal(detectDuplicate(db, { externalReference: 'REF-1' }).level, 'exact') })
test('duplicate: heuristic amount merchant date', (t) => { const { db } = fixture(t); db.insertTransaction(transaction()); assert.equal(detectDuplicate(db, { amount: 187_500, description: 'Belanja Alfamart', transactionDate: '2026-08-18T13:00:00+07:00', senderNumber: OWNER.number }).level, 'possible') })
test('duplicate: transaksi berbeda tidak diblokir', (t) => { const { db } = fixture(t); db.insertTransaction(transaction()); assert.equal(detectDuplicate(db, { amount: 50_000, description: 'Bensin', transactionDate: '2026-08-18T13:00:00+07:00', senderNumber: OWNER.number }).level, 'none') })
test('duplicate: similarity deterministik', () => { assert.ok(descriptionSimilarity('Belanja Alfamart', 'Alfamart belanja') > 0.9); assert.equal(descriptionSimilarity('Bensin', 'Sekolah'), 0) })

test('source: dibuat bersama transaksi', (t) => { const { db } = fixture(t); const x = db.insertTransaction(transaction({ sourceType: 'manual', sourceMessageId: 's1' })).transaction; assert.equal(db.getTransactionSources(x.id)[0].source_type, 'manual') })
test('source: tersedia pada detail repository', (t) => { const { db } = fixture(t); const x = db.insertTransaction(transaction({ sourceType: 'receipt', sourceHash: 'hash' })).transaction; assert.equal(db.getTransactionSources(x.id)[0].source_hash, 'hash') })
test('source: soft delete tidak merusak provenance', (t) => { const { db } = fixture(t); const x = db.insertTransaction(transaction({ sourceType: 'voice' })).transaction; db.softDeleteOwned(x.id, OWNER.number, NOW.toISOString()); assert.equal(db.getTransactionSources(x.id).length, 1) })

test('inbox: create', (t) => { const { db } = fixture(t); const row = db.createInbox({ senderNumber: OWNER.number, sourceType: 'receipt', extractedData: { amount: 1 }, createdAt: NOW.toISOString() }); assert.equal(row.status, 'pending') })
test('inbox: confirm creates transaction and provenance', (t) => { const { db } = fixture(t); const row = db.createInbox({ senderNumber: OWNER.number, sourceType: 'receipt', sourceMessageId: 'img', extractedData: { amount: 10_000, description: 'Sabun', category: 'Kebutuhan Rumah Tangga', transactionType: 'expense', transactionDate: NOW.toISOString(), qualityLevel: 'high' }, createdAt: NOW.toISOString() }); const result = db.confirmInbox({ id: row.id, sender: OWNER, messageId: 'save', now: NOW.toISOString(), transactionDate: NOW.toISOString() }); assert.equal(result.inserted, true); assert.equal(db.getTransactionSources(result.transaction.id).length, 1) })
test('inbox: cancel', (t) => { const { db } = fixture(t); const row = db.createInbox({ senderNumber: OWNER.number, sourceType: 'voice', extractedData: {}, createdAt: NOW.toISOString() }); assert.equal(db.setInboxStatus(row.id, OWNER.number, 'cancelled', NOW.toISOString()), true) })
test('inbox: user isolation', (t) => { const { db } = fixture(t); const row = db.createInbox({ senderNumber: OWNER.number, sourceType: 'voice', extractedData: {}, createdAt: NOW.toISOString() }); assert.equal(db.getInbox(row.id, OTHER.number), null); assert.equal(db.setInboxStatus(row.id, OTHER.number, 'cancelled', NOW.toISOString()), false) })
test('inbox: expired cleanup', (t) => { const { db } = fixture(t); const row = db.createInbox({ senderNumber: OWNER.number, sourceType: 'voice', extractedData: {}, expiresAt: '2026-01-01T00:00:00Z', createdAt: '2025-01-01T00:00:00Z' }); db.cleanupInbox(NOW.toISOString(), '2026-01-01T00:00:00Z'); assert.equal(db.getInbox(row.id).status, 'expired') })
test('inbox: possible duplicate requires force', (t) => { const { db } = fixture(t); const row = db.createInbox({ senderNumber: OWNER.number, sourceType: 'receipt', extractedData: { amount: 10_000, description: 'Makan', category: 'Makanan & Minuman', transactionType: 'expense', transactionDate: NOW.toISOString(), possibleDuplicateId: 9 }, createdAt: NOW.toISOString() }); assert.equal(db.confirmInbox({ id: row.id, sender: OWNER, messageId: 'x', now: NOW.toISOString(), transactionDate: NOW.toISOString() }).reason, 'possible_duplicate'); assert.equal(db.confirmInbox({ id: row.id, sender: OWNER, messageId: 'y', now: NOW.toISOString(), transactionDate: NOW.toISOString(), force: true }).inserted, true) })
test('inbox: source hash pending tidak membuat antrean ganda', (t) => { const { db } = fixture(t); const first = db.createInbox({ senderNumber: OWNER.number, sourceType: 'receipt', sourceHash: 'same', extractedData: {}, createdAt: NOW.toISOString() }); assert.equal(db.findPendingInboxDuplicate(OWNER.number, null, 'same').id, first.id) })

test('media: SHA-256 deterministic', () => assert.equal(sha256(Buffer.from('abc')), sha256(Buffer.from('abc'))))
test('media: image size limit', (t) => { const { config } = fixture(t, { maxImageSizeBytes: 4 }); const store = createMediaStore(config); assert.throws(() => store.temporary(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), 'image/png', 'image'), /batas/u) })
test('media: unsupported MIME', (t) => { const { config } = fixture(t); assert.throws(() => createMediaStore(config).validate(Buffer.from('zip'), 'application/zip', 'image'), /tidak didukung/u) })
test('media: MIME mismatch', () => assert.equal(sniffMime(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), 'image/jpeg'), null))
test('media: parameter codec voice note dinormalisasi', () => assert.equal(normalizeMediaMime('audio/ogg; codecs=opus'), 'audio/ogg'))
test('media: random filename prevents traversal', (t) => { const { config } = fixture(t); const file = createMediaStore(config).temporary(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), 'image/png', 'image'); assert.equal(path.dirname(file.path), config.mediaTempDir); assert.doesNotMatch(path.basename(file.path), /\.\.|[/\\]/u); file.cleanup() })
test('media: temporary cleanup', (t) => { const { config } = fixture(t); const file = createMediaStore(config).temporary(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), 'image/png', 'image'); file.cleanup(); assert.equal(fs.existsSync(file.path), false) })
test('media: archive disabled', (t) => { const { config } = fixture(t); const store = createMediaStore(config); const file = store.temporary(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), 'image/png', 'image'); assert.equal(store.archive(file), null); file.cleanup() })
test('media: archive enabled attachment path relative', (t) => { const { config } = fixture(t, { mediaStorageEnabled: true }); const store = createMediaStore(config); const file = store.temporary(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), 'image/png', 'image'); const archived = store.archive(file); assert.equal(path.isAbsolute(archived.relativePath), false); assert.ok(fs.existsSync(path.join(config.mediaArchiveDir, archived.relativePath))); file.cleanup() })

test('queue: bounded overload', async () => { const queue = createProcessingQueue({ concurrency: 1, maximum: 1 }); let release; const first = queue.add(() => new Promise((resolve) => { release = resolve })); await assert.rejects(queue.add(async () => {}), /QUEUE_FULL/u); release(); await first })
test('queue: worker failure tidak mematikan queue', async () => { const queue = createProcessingQueue(); await assert.rejects(queue.add(async () => { throw new Error('gagal') })); assert.equal(await queue.add(async () => 42), 42) })

test('multimodal: receipt membuat inbox dan tidak auto-save', async (t) => { const { db, config } = fixture(t); const processor = createMultimodalProcessor({ db, config, logger: { info() {}, warn() {} }, ocrProvider: { extractText: async () => receipt }, sttProvider: {}, mediaStore: createMediaStore(config), queue: createProcessingQueue(), clock: () => NOW }); const result = await processor.processImage(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), 'image/png', OWNER, 'img'); assert.equal(result.inbox.status, 'pending'); assert.equal(db.countActive(), 0) })
test('multimodal: voice membuat preview bukan transaksi', async (t) => { const { db, config } = fixture(t); const processor = createMultimodalProcessor({ db, config, logger: { info() {}, warn() {} }, ocrProvider: {}, sttProvider: { ready: () => true, transcribe: async () => 'makan 35rb pakai BCA' }, mediaStore: createMediaStore(config), queue: createProcessingQueue(), clock: () => NOW }); const result = await processor.processVoice(Buffer.from('OggSvoice'), 'audio/ogg', OWNER, 'audio'); assert.equal(result.inbox.extractedData.amount, 35_000); assert.equal(db.countActive(), 0) })
test('multimodal: missing STT model graceful error', async (t) => { const { db, config } = fixture(t); const processor = createMultimodalProcessor({ db, config, logger: { info() {}, warn() {} }, ocrProvider: {}, sttProvider: { ready: () => false }, mediaStore: createMediaStore(config), queue: createProcessingQueue() }); await assert.rejects(processor.processVoice(Buffer.from('OggSvoice'), 'audio/ogg', OWNER, 'audio'), /STT_MODEL_MISSING/u) })
test('multimodal: bank notification inbox', (t) => { const { db, config } = fixture(t); const processor = createMultimodalProcessor({ db, config, logger: { info() {} }, mediaStore: createMediaStore(config), queue: createProcessingQueue(), clock: () => NOW }); assert.equal(processor.processNotification('Pembayaran Rp20.000 di merchant KOPI 18/08/2026', OWNER, 'n').inbox.source_type, 'bank_notification') })
test('multimodal: referensi notifikasi disimpan sebagai provenance', (t) => { const { db, config } = fixture(t); const processor = createMultimodalProcessor({ db, config, logger: { info() {} }, mediaStore: createMediaStore(config), queue: createProcessingQueue(), clock: () => NOW }); const pending = processor.processNotification('Pembayaran Rp20.000 nomor referensi ABCD-1234 tanggal 18/08/2026', OWNER, 'n').inbox; const saved = db.confirmInbox({ id: pending.id, sender: OWNER, messageId: 'save-ref', now: NOW.toISOString(), transactionDate: NOW.toISOString() }); assert.equal(db.getTransactionSources(saved.transaction.id)[0].external_reference, 'ABCD-1234') })
test('multimodal: klasifikasi manual menerapkan kandidat parser', async (t) => { const { db, config } = fixture(t); const processor = createMultimodalProcessor({ db, config, logger: { info() {}, warn() {} }, ocrProvider: { extractText: async () => 'TOKO MAJU\nTOTAL Rp25.000' }, sttProvider: {}, mediaStore: createMediaStore(config), queue: createProcessingQueue(), clock: () => NOW }); const pending = (await processor.processImage(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), 'image/png', OWNER, 'unknown-image')).inbox; const handler = createCommandHandler({ db, config, clock: () => NOW }); assert.match(await handler('proses sebagai struk', OWNER), /diperbarui/u); const updated = db.getInbox(pending.id, OWNER.number); assert.equal(updated.source_type, 'receipt'); assert.equal(updated.extractedData.amount, 25_000) })
test('multimodal: statement inbox', (t) => { const { db, config } = fixture(t); const processor = createMultimodalProcessor({ db, config, logger: { info() {} }, mediaStore: createMediaStore(config), queue: createProcessingQueue(), clock: () => NOW }); assert.equal(processor.processStatement('18/08 A -10000\n18/08 B +20000', OWNER, 's').inbox.extractedData.itemsToImport.length, 2) })

test('statement import: atomic success', (t) => { const { db } = fixture(t); const items = parseStatementText('18/08 A -10000\n18/08 B +20000', { year: 2026 }); assert.equal(db.importTransactionsAtomic({ items, sender: OWNER, messageIdPrefix: 'i', sourceMessageId: 's', now: NOW.toISOString() }).length, 2) })
test('statement import: rollback on invalid row', (t) => { const { db } = fixture(t); assert.throws(() => db.importTransactionsAtomic({ items: [{ ...transaction(), messageId: undefined }, { ...transaction(), amount: 0 }], sender: OWNER, messageIdPrefix: 'i', sourceMessageId: 's', now: NOW.toISOString() })); assert.equal(db.countActive(), 0) })

function authHeader(user = 'admin', pass = 'secret') { return `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` }
async function dashboardFixture(t) { const item = fixture(t); const server = createDashboardServer({ db: item.db, config: item.config, logger: { error() {}, debug() {} }, clock: () => NOW }); await server.start(); t.after(() => server.stop()); return { ...item, server, base: `http://127.0.0.1:${server.address().port}` } }

test('dashboard: disabled by default config', (t) => { const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'v5-config-')); t.after(() => fs.rmSync(directory, { recursive: true, force: true })); const config = loadConfig({ TZ: 'Asia/Jakarta', ALLOWED_NUMBERS: OWNER.number, DB_PATH: path.join(directory, 'd.db'), AUTH_DIR: path.join(directory, 'auth') }); assert.equal(config.dashboardEnabled, false); assert.equal(config.dashboardBind, '127.0.0.1') })
test('dashboard: enabled requires password', (t) => { const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'v5-config-')); t.after(() => fs.rmSync(directory, { recursive: true, force: true })); assert.throws(() => loadConfig({ TZ: 'Asia/Jakarta', ALLOWED_NUMBERS: OWNER.number, DB_PATH: path.join(directory, 'd.db'), AUTH_DIR: path.join(directory, 'auth'), DASHBOARD_ENABLED: 'true' }), /DASHBOARD_PASSWORD/u) })
test('dashboard: authentication required', async (t) => { const { base } = await dashboardFixture(t); assert.equal((await fetch(base)).status, 401) })
test('dashboard: wrong password rejected', async (t) => { const { base } = await dashboardFixture(t); assert.equal((await fetch(base, { headers: { authorization: authHeader('admin', 'wrong') } })).status, 401) })
test('dashboard: overview requires correct auth', async (t) => { const { base } = await dashboardFixture(t); assert.equal((await fetch(base, { headers: { authorization: authHeader() } })).status, 200) })
test('dashboard: transactions requires auth', async (t) => { const { base } = await dashboardFixture(t); assert.equal((await fetch(`${base}/transactions`)).status, 401) })
test('dashboard: cannot mutate transactions', async (t) => { const { base } = await dashboardFixture(t); assert.equal((await fetch(`${base}/transactions`, { method: 'POST', headers: { authorization: authHeader() } })).status, 405) })
test('dashboard: chart API protected', async (t) => { const { base } = await dashboardFixture(t); assert.equal((await fetch(`${base}/dashboard/api/overview`)).status, 401); assert.equal((await fetch(`${base}/dashboard/api/overview`, { headers: { authorization: authHeader() } })).status, 200) })
test('dashboard: pagination 50 rows', (t) => { const { db } = fixture(t); for (let i = 0; i < 55; i += 1) db.insertTransaction(transaction({ messageId: `p${i}` })); const result = queryDashboardTransactions(db, new URL('http://x/transactions?page=2'), 50); assert.equal(result.rows.length, 5) })
for (const [filter, value, field] of [['category', 'Kebutuhan Rumah Tangga', 'category'], ['account', 'Tidak Ditentukan', 'account'], ['merchant', 'Alfamart', 'merchant'], ['member', 'Ayah', 'sender_name']]) test(`dashboard: filter ${filter}`, (t) => { const { db } = fixture(t); db.insertTransaction(transaction()); const result = queryDashboardTransactions(db, new URL(`http://x/transactions?${filter}=${encodeURIComponent(value)}`), 50); assert.equal(result.rows[0][field], value) })
test('dashboard: tag filter parameterized', (t) => { const { db } = fixture(t); db.insertTransaction(transaction({ description: 'Makan #kantor' })); assert.equal(queryDashboardTransactions(db, new URL('http://x/transactions?tag=kantor'), 50).total, 1) })
test('dashboard: timing safe helper', () => { assert.equal(timingSafeTextEqual('secret', 'secret'), true); assert.equal(timingSafeTextEqual('secret', 'wrong'), false) })
test('dashboard: no mutation routes in unknown path', async (t) => { const { base } = await dashboardFixture(t); assert.equal((await fetch(`${base}/api/create`, { method: 'POST', headers: { authorization: authHeader() } })).status, 405) })

test('commands: inbox isolation dan konfirmasi', async (t) => { const { db, config } = fixture(t); const row = db.createInbox({ senderNumber: OWNER.number, sourceType: 'voice', extractedData: { amount: 20_000, description: 'Kopi', category: 'Makanan & Minuman', transactionType: 'expense', transactionDate: NOW.toISOString() }, createdAt: NOW.toISOString() }); const handler = createCommandHandler({ db, config, clock: () => NOW }); assert.match(await handler(`detail inbox ${row.id}`, OTHER), /bukan milik/u); assert.match(await handler(`simpan inbox ${row.id}`, { ...OWNER, messageId: 'save' }), /berhasil/u) })
test('commands: viewer/non-owner tidak bisa confirm', async (t) => { const { db, config } = fixture(t); const row = db.createInbox({ senderNumber: OWNER.number, sourceType: 'voice', extractedData: { amount: 20_000 }, createdAt: NOW.toISOString() }); const handler = createCommandHandler({ db, config, clock: () => NOW }); assert.match(await handler(`simpan inbox ${row.id}`, OTHER), /bukan milik/u) })
test('commands: rekonsiliasi', async (t) => { const { db, config } = fixture(t); const handler = createCommandHandler({ db, config, clock: () => NOW }); assert.match(await handler('rekonsiliasi', OWNER), /REKONSILIASI/u) })
test('commands: status sistem admin', async (t) => { const { db, config } = fixture(t); config.sttReady = () => false; const handler = createCommandHandler({ db, config, clock: () => NOW }); assert.match(await handler('status sistem', OWNER), /OCR/u); assert.match(await handler('status sistem', OTHER), /admin/u) })
test('commands: bantuan media tersedia', async (t) => { const { db, config } = fixture(t); const handler = createCommandHandler({ db, config, clock: () => NOW }); assert.match(await handler('bantuan media', OWNER), /multimodal/u) })

test('migration V5: schema, data, auth, backup dan idempotence', (t) => { const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-v5-')); const filename = path.join(directory, 'old.db'); const backupDir = path.join(directory, 'backups'); const auth = path.join(directory, 'auth'); fs.mkdirSync(auth); fs.writeFileSync(path.join(auth, 'marker'), 'aman'); const first = openDatabase(filename, { skipBackup: true }); first.insertTransaction(transaction({ messageId: 'old' })); first.raw.exec('DROP TABLE transaction_sources; DROP TABLE transaction_inbox; DROP TABLE transaction_attachments; DELETE FROM schema_migrations WHERE version=15'); first.close(); const migrated = openDatabase(filename, { backupDir, now: NOW }); assert.equal(migrated.getAppliedMigrations().at(-1).version, 15); assert.equal(migrated.countActive(), 1); migrated.close(); const again = openDatabase(filename, { backupDir }); assert.equal(again.migrationResult.applied.length, 0); again.close(); assert.equal(fs.readFileSync(path.join(auth, 'marker'), 'utf8'), 'aman'); assert.ok(fs.readdirSync(backupDir).some((name) => name.startsWith('pre-v5-migration-'))); t.after(() => fs.rmSync(directory, { recursive: true, force: true })) })

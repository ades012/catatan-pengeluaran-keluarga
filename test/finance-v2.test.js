import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { normalizeAccount, parseAccountSuffix } from '../src/accounts.js'
import { cleanupOldBackups, createVerifiedBackup } from '../src/backup.js'
import { createCommandHandler } from '../src/commands.js'
import { createCsv } from '../src/csv-export.js'
import { openDatabase } from '../src/database.js'
import { categorizeIncome } from '../src/income-categorizer.js'
import { createMonthlyReport, createScheduler } from '../src/scheduler.js'
import { parseTransactionDate } from '../src/transaction-date.js'

const OWNER = { number: '6281234567890', jid: '6281234567890@s.whatsapp.net', name: 'Ayah', messageId: 'cmd-1' }
const OTHER = { number: '6289876543210', jid: '6289876543210@s.whatsapp.net', name: 'Ibu', messageId: 'cmd-2' }

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-v2-'))
  const db = openDatabase(path.join(directory, 'expenses.db'), { skipBackup: true })
  t.after(() => { db.close(); fs.rmSync(directory, { recursive: true, force: true }) })
  return { db, directory }
}

function tx(overrides = {}) {
  return { messageId: `m-${Math.random()}`, senderJid: OWNER.jid, senderNumber: OWNER.number, senderName: OWNER.name,
    description: 'Makan', amount: 25_000, category: 'Makanan & Minuman', transactionDate: '2026-08-06T12:00:00+07:00',
    rawMessage: 'makan 25rb', createdAt: '2026-08-06T05:00:00.000Z', transactionType: 'expense', account: 'Cash', ...overrides }
}

function config(directory, overrides = {}) {
  return { maxExpenseAmount: 1_000_000_000, backdateLimitDays: 90, defaultAccount: 'Tidak Ditentukan',
    adminNumbers: new Set([OWNER.number]), exportDir: path.join(directory, 'exports'), backupDir: path.join(directory, 'backups'),
    timezone: 'Asia/Jakarta', allowedNumbers: new Set([OWNER.number]), monthlyReportEnabled: true,
    monthlyReportTime: '20:00', monthlyReportRecipients: new Set([OWNER.number]), backupEnabled: false,
    backupTime: '02:00', backupRetentionDays: 30, ...overrides }
}

test('pemasukan dan transaksi lama dihitung terpisah dengan sisa keuangan', (t) => {
  const { db } = fixture(t)
  db.insertTransaction(tx({ messageId: 'expense' }))
  db.insertTransaction(tx({ messageId: 'income', transactionType: 'income', description: 'Gaji', category: 'Gaji', amount: 5_000_000 }))
  const summary = db.getFinancialSummary('2026-08-01T00:00:00+07:00', '2026-09-01T00:00:00+07:00')
  assert.equal(summary.income, 5_000_000); assert.equal(summary.expense, 25_000); assert.equal(summary.balance, 4_975_000)
})

test('kategorisasi pemasukan gaji dan fallback', () => {
  assert.equal(categorizeIncome('gaji bulanan'), 'Gaji'); assert.equal(categorizeIncome('hasil misterius'), 'Pemasukan Lainnya')
})

test('anggaran dan alert 80/100 persen hanya satu kali', (t) => {
  const { db } = fixture(t); db.upsertBudget({ year: 2026, month: 8, category: 'Makanan & Minuman', amount: 100_000, createdBy: OWNER.number, now: new Date().toISOString() })
  db.insertTransaction(tx({ amount: 85_000 }))
  assert.deepEqual(db.claimBudgetAlerts(2026, 8, 'Makanan & Minuman', new Date().toISOString()).map((x) => x.threshold), [80])
  assert.deepEqual(db.claimBudgetAlerts(2026, 8, 'Makanan & Minuman', new Date().toISOString()), [])
  db.insertTransaction(tx({ messageId: 'second', amount: 20_000 }))
  assert.deepEqual(db.claimBudgetAlerts(2026, 8, 'Makanan & Minuman', new Date().toISOString()).map((x) => x.threshold), [100])
})

test('akun via bca dinormalisasi dan dipisahkan', () => {
  assert.deepEqual(parseAccountSuffix('makan 25rb via bca'), { ok: true, text: 'makan 25rb', account: 'BCA' }); assert.equal(normalizeAccount('gopay'), 'GoPay')
})

test('transfer tidak dihitung sebagai pemasukan atau pengeluaran', async (t) => {
  const { db, directory } = fixture(t); const handler = createCommandHandler({ db, config: config(directory), clock: () => new Date('2026-08-06T10:00:00Z') })
  assert.match(await handler('transfer bca ke gopay 200rb', OWNER), /berhasil/u)
  const sum = db.getFinancialSummary('2026-08-01T00:00:00+07:00', '2026-09-01T00:00:00+07:00')
  assert.equal(sum.expense, 0); assert.equal(sum.income, 0); assert.equal(sum.transfer_count, 1)
})

test('edit nominal dan kategori membuat audit log', async (t) => {
  const { db, directory } = fixture(t); const item = db.insertTransaction(tx()).transaction
  const handler = createCommandHandler({ db, config: config(directory), clock: () => new Date('2026-08-06T10:00:00Z') })
  OWNER.messageId = 'edit-1'; await handler(`edit ${item.id} nominal 35rb`, OWNER); await handler(`konfirmasi edit ${item.id}`, OWNER)
  assert.equal(db.getTransaction(item.id).amount, 35_000)
  await handler(`edit ${item.id} kategori transportasi`, OWNER); await handler(`konfirmasi edit ${item.id}`, OWNER)
  assert.equal(db.getTransaction(item.id).category, 'Transportasi')
  assert.equal(db.raw.prepare("SELECT COUNT(*) count FROM transaction_audit_logs WHERE action='update'").get().count, 2)
})

test('edit ditolak untuk nomor lain dan konfirmasi kedaluwarsa', async (t) => {
  const { db, directory } = fixture(t); const item = db.insertTransaction(tx()).transaction; let now = new Date('2026-08-06T10:00:00Z')
  const handler = createCommandHandler({ db, config: config(directory), clock: () => now })
  assert.match(await handler(`edit ${item.id} nominal 35rb`, OTHER), /bukan milik/u)
  await handler(`edit ${item.id} nominal 35rb`, OWNER); now = new Date('2026-08-06T10:06:00Z')
  assert.match(await handler(`konfirmasi edit ${item.id}`, OWNER), /kedaluwarsa/u); assert.equal(db.getTransaction(item.id).amount, 25_000)
})

test('tanggal kemarin dan tanggal lengkap diparse serta masa depan/lebih 90 hari ditolak', () => {
  const now = new Date('2026-08-06T12:00:00+07:00')
  const yesterday = parseTransactionDate('kemarin makan 35rb', { now }); assert.equal(yesterday.ok, true); assert.match(yesterday.date, /^2026-08-05/u)
  const full = parseTransactionDate('makan 25rb tanggal 1 Agustus 2026', { now }); assert.equal(full.ok, true); assert.match(full.date, /^2026-08-01/u)
  assert.equal(parseTransactionDate('makan 25rb 10 Agustus 2026', { now }).code, 'future_date')
  assert.equal(parseTransactionDate('makan 25rb 1 Januari 2026', { now }).code, 'too_old')
  assert.match(parseTransactionDate('makan 25rb tanggal 10', { now }).note, /bulan sebelumnya/u)
})

test('perbandingan bulan menangani pembagi nol tanpa NaN/Infinity', async (t) => {
  const { db, directory } = fixture(t); db.insertTransaction(tx())
  const handler = createCommandHandler({ db, config: config(directory), clock: () => new Date('2026-08-06T10:00:00Z') })
  const output = await handler('bandingkan Agustus 2026', OWNER)
  assert.match(output, /pembagi nol/u); assert.doesNotMatch(output, /NaN|Infinity/u)
})

test('scheduled report dicatat satu kali per penerima dan periode', async (t) => {
  const { db, directory } = fixture(t); let sent = 0
  const scheduler = createScheduler({ db, config: config(directory), logger: { error() {} }, sendText: async () => { sent += 1 }, clock: () => new Date('2026-08-31T20:00:00+07:00') })
  await scheduler.runOnce(); await scheduler.runOnce(); assert.equal(sent, 1)
  assert.match(createMonthlyReport(db, 2026, 8), /Laporan Keuangan/u)
})

test('tagihan rutin dapat dibayar sekali per bulan', async (t) => {
  const { db, directory } = fixture(t); const handler = createCommandHandler({ db, config: config(directory), clock: () => new Date('2026-08-06T10:00:00Z') })
  const added = await handler('tambah tagihan listrik tanggal 5 estimasi 400rb via bca', OWNER); assert.match(added, /berhasil/u)
  const bill = db.listRecurringBills()[0]; await handler(`bayar tagihan ${bill.id} 375rb`, OWNER)
  OWNER.messageId = 'pay-1'; assert.match(await handler(`konfirmasi bayar tagihan ${bill.id}`, OWNER), /dicatat/u)
  assert.match(await handler(`bayar tagihan ${bill.id}`, OWNER), /sudah dibayar/u)
})

test('CSV memiliki BOM, kolom wajib, dan export semua hanya admin', async (t) => {
  const { db, directory } = fixture(t); db.insertTransaction(tx())
  const csv = createCsv(db.listTransactionsForExport()); assert.equal(csv.charCodeAt(0), 0xFEFF); assert.match(csv, /tanggal_transaksi/u)
  const handler = createCommandHandler({ db, config: config(directory), clock: () => new Date('2026-08-06T10:00:00Z') })
  assert.match(await handler('export semua', OTHER), /hanya tersedia untuk admin/u)
  const result = await handler('export bulan ini', OWNER); assert.equal(fs.existsSync(result.document.filePath), true); result.cleanup()
})

test('backup SQLite diverifikasi dan cleanup hanya backup otomatis lama', async (t) => {
  const { db, directory } = fixture(t); db.insertTransaction(tx()); const backupDir = path.join(directory, 'backups')
  const result = await createVerifiedBackup({ db, backupDir, now: new Date('2026-08-06T02:00:00+07:00') }); assert.ok(result.sizeBytes > 0)
  const old = path.join(backupDir, 'expenses-2020-01-01-020000.db'); fs.copyFileSync(result.destination, old); fs.utimesSync(old, new Date(0), new Date(0))
  const protectedFile = path.join(backupDir, 'pre-migration-20200101-000000.db'); fs.copyFileSync(result.destination, protectedFile); fs.utimesSync(protectedFile, new Date(0), new Date(0))
  assert.equal(cleanupOldBackups(backupDir, 30, Date.now()), 1); assert.equal(fs.existsSync(protectedFile), true)
})

test('database schema lama dimigrasikan dengan backup dan transaksi menjadi expense', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-v2-')); const filename = path.join(directory, 'legacy.db'); const backupDir = path.join(directory, 'backups')
  const legacy = new Database(filename); legacy.exec(`CREATE TABLE transactions (id INTEGER PRIMARY KEY AUTOINCREMENT,message_id TEXT UNIQUE NOT NULL,sender_jid TEXT NOT NULL,sender_number TEXT NOT NULL,sender_name TEXT,description TEXT NOT NULL,amount INTEGER NOT NULL,category TEXT NOT NULL,transaction_date TEXT NOT NULL,raw_message TEXT,created_at TEXT NOT NULL,deleted_at TEXT);`)
  legacy.prepare('INSERT INTO transactions (message_id,sender_jid,sender_number,description,amount,category,transaction_date,created_at) VALUES (?,?,?,?,?,?,?,?)').run('old','x','6281234567890','Makan',1000,'Makanan & Minuman','2026-01-01T00:00:00+07:00','2026-01-01T00:00:00Z'); legacy.close()
  const db = openDatabase(filename, { backupDir, now: new Date('2026-08-06T01:02:03Z') })
  t.after(() => { db.close(); fs.rmSync(directory, { recursive: true, force: true }) })
  assert.equal(db.getTransaction(1).transaction_type, 'expense'); assert.equal(db.getAppliedMigrations().length, 15)
  assert.equal(fs.readdirSync(backupDir).some((name) => /^pre-(?:(?:v3|v5)-)?migration-/u.test(name)), true)
})

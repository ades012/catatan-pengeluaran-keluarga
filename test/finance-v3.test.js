import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { createCommandHandler } from '../src/commands.js'
import { openDatabase } from '../src/database.js'
import { formatInsights, formatProjection, formatStatus, formatWeeklyReport, getFamilyBudgetStatus, getProjection, getWeekRange } from '../src/finance-reports.js'
import { createScheduler } from '../src/scheduler.js'
import { parseSearch } from '../src/search-parser.js'

const OWNER = { number: '6281234567890', jid: '6281234567890@s.whatsapp.net', name: 'Ayah', messageId: 'cmd' }

function fixture(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-v3-'))
  const db = openDatabase(path.join(directory, 'expenses.db'), { skipBackup: true, ...options })
  t.after(() => { db.close(); fs.rmSync(directory, { recursive: true, force: true }) })
  return { db, directory }
}

function config(directory, overrides = {}) {
  return { maxExpenseAmount: 1_000_000_000, backdateLimitDays: 90, defaultAccount: 'Tidak Ditentukan', projectionMinDays: 5,
    adminNumbers: new Set([OWNER.number]), exportDir: path.join(directory, 'exports'), backupDir: path.join(directory, 'backups'),
    timezone: 'Asia/Jakarta', allowedNumbers: new Set([OWNER.number]), accountBalanceWarningEnabled: true, ...overrides }
}

function transaction(overrides = {}) {
  return { messageId: `m-${Math.random()}`, senderJid: OWNER.jid, senderNumber: OWNER.number, senderName: OWNER.name,
    description: 'Makan', amount: 50_000, category: 'Makanan & Minuman', transactionDate: '2026-08-18T12:00:00+07:00',
    rawMessage: null, createdAt: '2026-08-18T05:00:00.000Z', transactionType: 'expense', account: 'BCA', ...overrides }
}

function addAccount(db, name = 'BCA', type = 'bank') {
  return db.createFinancialAccount({ name, accountType: type, createdBy: OWNER.number, createdAt: '2026-08-18T00:00:00Z' })
}

function setBalance(db, name, amount, id = 'balance') {
  return db.setAccountBalance({ name, targetBalance: amount, sender: OWNER, messageId: id, now: '2026-08-18T00:00:00Z', transactionDate: '2026-08-18T07:00:00+07:00' })
}

test('account dibuat dan duplicate normalized account ditolak', (t) => {
  const { db } = fixture(t); addAccount(db, 'Bank Jago'); assert.throws(() => addAccount(db, '  BANK   JAGO '), /sudah tersedia/u)
})

test('expense debit dan income credit tercatat dalam ledger', (t) => {
  const { db } = fixture(t); addAccount(db); setBalance(db, 'BCA', 1_000_000)
  db.insertTransaction(transaction()); assert.equal(db.getFinancialAccount('bca').current_balance, 950_000)
  db.insertTransaction(transaction({ transactionType: 'income', messageId: 'income', amount: 200_000, category: 'Gaji' }))
  assert.equal(db.getFinancialAccount('BCA').current_balance, 1_150_000); assert.equal(db.raw.prepare('SELECT COUNT(1) n FROM account_ledger').get().n, 3)
})

test('transfer atomic memindahkan saldo tanpa mengubah income expense', (t) => {
  const { db } = fixture(t); addAccount(db); addAccount(db, 'GoPay', 'ewallet'); setBalance(db, 'BCA', 500_000)
  db.insertTransaction(transaction({ messageId: 'transfer', transactionType: 'transfer', amount: 300_000, category: 'Transfer', account: null, sourceAccount: 'BCA', destinationAccount: 'GoPay' }))
  assert.equal(db.getFinancialAccount('BCA').current_balance, 200_000); assert.equal(db.getFinancialAccount('GoPay').current_balance, 300_000)
  const summary = db.getFinancialSummary('2026-08-01T00:00:00+07:00', '2026-09-01T00:00:00+07:00'); assert.equal(summary.expense, 0); assert.equal(summary.income, 0)
})

test('transfer rollback seluruhnya bila debit ditolak', (t) => {
  const { db } = fixture(t, { allowNegativeBalance: false }); addAccount(db); addAccount(db, 'GoPay', 'ewallet'); setBalance(db, 'BCA', 100_000)
  assert.throws(() => db.insertTransaction(transaction({ transactionType: 'transfer', amount: 200_000, category: 'Transfer', account: null, sourceAccount: 'BCA', destinationAccount: 'GoPay' })), /tidak cukup/u)
  assert.equal(db.getFinancialAccount('BCA').current_balance, 100_000); assert.equal(db.getFinancialAccount('GoPay').current_balance, 0); assert.equal(db.countActive(), 0)
})

test('negative balance dapat diizinkan atau ditolak', (t) => {
  const allowed = fixture(t); addAccount(allowed.db); allowed.db.insertTransaction(transaction()); assert.equal(allowed.db.getFinancialAccount('BCA').current_balance, -50_000)
  const denied = fixture(t, { allowNegativeBalance: false }); addAccount(denied.db); assert.throws(() => denied.db.insertTransaction(transaction()), /tidak cukup/u)
})

test('set saldo menghasilkan adjustment dan rebuild memakai ledger', (t) => {
  const { db } = fixture(t); addAccount(db); setBalance(db, 'BCA', 1_000_000); db.insertTransaction(transaction())
  const adjustment = setBalance(db, 'BCA', 1_100_000, 'adjust'); assert.equal(adjustment.delta, 150_000); assert.equal(adjustment.transaction.transaction_type, 'adjustment')
  db.raw.prepare('UPDATE financial_accounts SET current_balance=123 WHERE normalized_name=?').run('bca')
  const rebuilt = db.rebuildAccountBalances({ changedBy: OWNER.number, now: '2026-08-18T06:00:00Z' }); assert.equal(rebuilt.corrections.length, 1); assert.equal(db.getFinancialAccount('BCA').current_balance, 1_100_000)
})

test('edit dan soft delete transaksi menjaga saldo ledger konsisten', (t) => {
  const { db } = fixture(t); addAccount(db); setBalance(db, 'BCA', 1_000_000); const item = db.insertTransaction(transaction()).transaction
  db.updateOwnedTransaction(item.id, OWNER.number, { amount: 100_000 }, '2026-08-18T06:00:00Z'); assert.equal(db.getFinancialAccount('BCA').current_balance, 900_000)
  db.softDeleteOwned(item.id, OWNER.number, '2026-08-18T07:00:00Z'); assert.equal(db.getFinancialAccount('BCA').current_balance, 1_000_000)
})

test('create, partial, full, dan overpayment utang', (t) => {
  const { db } = fixture(t); addAccount(db); setBalance(db, 'BCA', 1_000_000)
  const debt = db.createDebt({ type: 'debt', personName: 'Budi', description: '-', amount: 500_000, createdBy: OWNER.number, now: '2026-08-18T00:00:00Z' })
  let paid = db.payDebt({ debtId: debt.id, amount: 200_000, account: 'BCA', sender: OWNER, messageId: 'd1', now: '2026-08-18T01:00:00Z', transactionDate: '2026-08-18T08:00:00+07:00' })
  assert.equal(paid.debt.status, 'partial'); assert.equal(paid.debt.remaining_amount, 300_000); assert.equal(db.getFinancialAccount('BCA').current_balance, 800_000)
  assert.throws(() => db.payDebt({ debtId: debt.id, amount: 400_000, account: 'BCA', sender: OWNER, messageId: 'over', now: '2026-08-18T02:00:00Z', transactionDate: '2026-08-18T09:00:00+07:00' }), /melebihi/u)
  paid = db.payDebt({ debtId: debt.id, amount: 300_000, account: 'BCA', sender: OWNER, messageId: 'd2', now: '2026-08-18T03:00:00Z', transactionDate: '2026-08-18T10:00:00+07:00' }); assert.equal(paid.debt.status, 'paid')
})

test('piutang partial dan full menambah saldo akun', (t) => {
  const { db } = fixture(t); addAccount(db)
  const item = db.createDebt({ type: 'receivable', personName: 'Andi', description: '-', amount: 300_000, createdBy: OWNER.number, now: '2026-08-18T00:00:00Z' })
  db.payDebt({ debtId: item.id, amount: 100_000, account: 'BCA', sender: OWNER, messageId: 'r1', now: '2026-08-18T01:00:00Z', transactionDate: '2026-08-18T08:00:00+07:00' }); assert.equal(db.getDebt(item.id).status, 'partial')
  db.payDebt({ debtId: item.id, amount: 200_000, account: 'BCA', sender: OWNER, messageId: 'r2', now: '2026-08-18T02:00:00Z', transactionDate: '2026-08-18T09:00:00+07:00' }); assert.equal(db.getDebt(item.id).status, 'paid'); assert.equal(db.getFinancialAccount('BCA').current_balance, 300_000)
})

test('utang dan piutang menggunakan soft delete milik pembuat', (t) => {
  const { db } = fixture(t); const item = db.createDebt({ type: 'debt', personName: 'Budi', description: '-', amount: 10_000, createdBy: OWNER.number, now: '2026-08-18T00:00:00Z' })
  assert.equal(db.softDeleteDebt(item.id, 'debt', '6280000000000', '2026-08-18T01:00:00Z'), false); assert.equal(db.softDeleteDebt(item.id, 'debt', OWNER.number, '2026-08-18T01:00:00Z'), true); assert.equal(db.getDebt(item.id), null)
})

test('financial goal contribution menghitung progress dan completion sekali', (t) => {
  const { db } = fixture(t); const goal = db.createGoal({ name: 'Dana Darurat', targetAmount: 1_000_000, createdBy: OWNER.number, now: '2026-08-18T00:00:00Z' })
  let result = db.contributeGoal({ goalId: goal.id, amount: 400_000, sender: OWNER, messageId: 'g1', now: '2026-08-18T01:00:00Z', transactionDate: '2026-08-18T08:00:00+07:00' }); assert.equal(result.goal.current_amount, 400_000); assert.equal(result.justCompleted, false)
  result = db.contributeGoal({ goalId: goal.id, amount: 600_000, sender: OWNER, messageId: 'g2', now: '2026-08-18T02:00:00Z', transactionDate: '2026-08-18T09:00:00+07:00' }); assert.equal(result.goal.status, 'completed'); assert.equal(result.justCompleted, true)
  assert.equal(db.markGoalCompletionNotified(goal.id), true); assert.equal(db.markGoalCompletionNotified(goal.id), false)
})

test('goal contribution dari akun mengurangi saldo tetapi bukan expense', (t) => {
  const { db } = fixture(t); addAccount(db); setBalance(db, 'BCA', 1_000_000); const goal = db.createGoal({ name: 'Liburan', targetAmount: 2_000_000, createdBy: OWNER.number, now: '2026-08-18T00:00:00Z' })
  db.contributeGoal({ goalId: goal.id, amount: 500_000, sourceAccount: 'BCA', sender: OWNER, messageId: 'goal-transfer', now: '2026-08-18T01:00:00Z', transactionDate: '2026-08-18T08:00:00+07:00' })
  assert.equal(db.getFinancialAccount('BCA').current_balance, 500_000); assert.equal(db.getTotals('2026-08-01T00:00:00+07:00', '2026-09-01T00:00:00+07:00').total, 0)
})

test('family budget, remaining, safe daily, over budget, dan no budget', (t) => {
  const { db } = fixture(t); const now = new Date('2026-08-18T12:00:00+07:00')
  assert.equal(getFamilyBudgetStatus(db, now).budget, null)
  db.upsertFamilyBudget({ year: 2026, month: 8, amount: 5_000_000, createdBy: OWNER.number, now: now.toISOString() }); db.insertTransaction(transaction({ amount: 3_200_000 }))
  let status = getFamilyBudgetStatus(db, now); assert.equal(status.remaining, 1_800_000); assert.equal(status.remainingDays, 14); assert.equal(status.safeDaily, 128_571)
  db.insertTransaction(transaction({ messageId: 'over-budget', amount: 2_000_000 })); status = getFamilyBudgetStatus(db, now); assert.ok(status.remaining < 0); assert.equal(status.safeDaily, 0)
})

test('search description, category, account, month, amount, pagination aman', (t) => {
  const { db } = fixture(t); for (let i = 0; i < 12; i += 1) db.insertTransaction(transaction({ messageId: `s${i}`, description: i ? 'Bensin' : "x' OR 1=1 --", category: 'Transportasi', account: i % 2 ? 'BCA' : 'Cash', amount: 50_000 + i * 10_000 }))
  assert.equal(db.searchTransactions({ term: 'bensin' }, 10, 0).total, 11); assert.equal(db.searchTransactions({ category: 'Transportasi' }, 10, 10).rows.length, 2)
  assert.ok(db.searchTransactions({ account: 'BCA' }).total > 0); assert.equal(db.searchTransactions({ minAmount: 100_000, maxAmount: 150_000 }).total, 6)
  assert.equal(db.searchTransactions({ term: "' OR 1=1 --" }).total, 1)
  const parsed = parseSearch('bensin Agustus 2026 >50rb', { now: new Date('2026-08-18T12:00:00+07:00') }); assert.equal(parsed.ok, true); assert.match(parsed.filters.start, /^2026-08/u)
})

test('index laporan dan ledger dipakai oleh query penting', (t) => {
  const { db } = fixture(t)
  const ledgerPlan = db.raw.prepare('EXPLAIN QUERY PLAN SELECT * FROM account_ledger WHERE account_id=? ORDER BY id').all(1).map((x) => x.detail).join(' ')
  const reportPlan = db.raw.prepare('EXPLAIN QUERY PLAN SELECT * FROM transactions WHERE transaction_type=? AND transaction_date>=? AND transaction_date<?').all('expense', '2026-08-01', '2026-09-01').map((x) => x.detail).join(' ')
  assert.match(ledgerPlan, /idx_account_ledger_account/u); assert.match(reportPlan, /idx_transactions_type_date/u)
})

test('weekly range, total, comparison nol, dan timezone konsisten', (t) => {
  const { db } = fixture(t); db.insertTransaction(transaction())
  const now = new Date('2026-08-18T20:00:00+07:00'); const range = getWeekRange(now); assert.match(range.start, /^2026-08-17/u)
  const output = formatWeeklyReport(db, now); assert.match(output, /Rp50\.000/u); assert.match(output, /Belum ada data minggu sebelumnya/u); assert.doesNotMatch(output, /NaN|Infinity/u)
})

test('weekly scheduler tidak mengirim duplicate', async (t) => {
  const { db, directory } = fixture(t); let sent = 0; const now = new Date('2026-08-23T20:00:00+07:00')
  const scheduler = createScheduler({ db, config: { ...config(directory), weeklyReportEnabled: true, weeklyReportDay: 0, weeklyReportTime: '20:00', weeklyReportRecipients: new Set([OWNER.number]), monthlyReportEnabled: false, backupEnabled: false }, logger: { error() {} }, sendText: async () => { sent += 1 }, clock: () => now })
  await scheduler.runOnce(); await scheduler.runOnce(); assert.equal(sent, 1)
})

test('insight menghitung rata-rata, kategori, transaksi, hari tertinggi, dan zero denominator aman', (t) => {
  const { db } = fixture(t); db.insertTransaction(transaction()); db.insertTransaction(transaction({ messageId: 'i2', amount: 100_000, transactionDate: '2026-08-17T12:00:00+07:00' }))
  const output = formatInsights(db, new Date('2026-08-18T12:00:00+07:00')); assert.match(output, /Rata-rata/u); assert.match(output, /Kategori terbesar/u); assert.match(output, /Transaksi terbesar/u); assert.doesNotMatch(output, /NaN|Infinity/u)
})

test('projection formula, minimum day, budget opsional, tanpa Infinity atau NaN', (t) => {
  const { db } = fixture(t); db.insertTransaction(transaction({ amount: 3_125_000 })); const now = new Date('2026-08-18T12:00:00+07:00')
  let projection = getProjection(db, now, 'Asia/Jakarta', 5); assert.equal(projection.projected, Math.round(3_125_000 * 31 / 18)); assert.equal(projection.budget, null)
  assert.match(formatProjection(db, new Date('2026-08-03T12:00:00+07:00'), 'Asia/Jakarta', 5), /terlalu sedikit/u)
  db.upsertFamilyBudget({ year: 2026, month: 8, amount: 4_500_000, createdBy: OWNER.number, now: now.toISOString() }); const output = formatProjection(db, now, 'Asia/Jakarta', 5); assert.match(output, /Budget/u); assert.doesNotMatch(output, /NaN|Infinity/u)
})

test('status aman dengan data lengkap maupun section kosong dan panjang dibatasi', (t) => {
  const empty = fixture(t); let output = formatStatus(empty.db, new Date('2026-08-18T12:00:00+07:00'), 'Asia/Jakarta', 5); assert.match(output, /Belum ada budget/u); assert.match(output, /Belum ada target/u); assert.equal(output.length < 4000, true)
  const full = fixture(t); addAccount(full.db); full.db.createGoal({ name: 'Dana Darurat', targetAmount: 1_000_000, createdBy: OWNER.number, now: '2026-08-18T00:00:00Z' }); full.db.createDebt({ type: 'debt', personName: 'Budi', description: '-', amount: 100_000, createdBy: OWNER.number, now: '2026-08-18T00:00:00Z' }); output = formatStatus(full.db, new Date('2026-08-18T12:00:00+07:00'), 'Asia/Jakarta', 5); assert.match(output, /Dana Darurat/u); assert.match(output, /UTANG/u)
})

test('command baru account, debt, goal, budget, search, report, projection dan status bekerja', async (t) => {
  const { db, directory } = fixture(t); const now = new Date('2026-08-18T12:00:00+07:00'); const handler = createCommandHandler({ db, config: config(directory), clock: () => now })
  assert.match(await handler('tambah akun Jago bank', OWNER), /berhasil/u); assert.match(await handler('set saldo jago 3jt', { ...OWNER, messageId: 'set' }), /dikoreksi/u)
  assert.match(await handler('utang ke Budi 500rb', OWNER), /Utang dicatat/u); assert.match(await handler('buat target Dana Darurat 10jt', OWNER), /Target berhasil/u)
  assert.match(await handler('atur budget bulanan 5jt', OWNER), /ditetapkan/u); assert.match(await handler('budget hari ini', OWNER), /BUDGET AMAN/u)
  db.insertTransaction(transaction({ account: 'Jago' })); assert.match(await handler('cari makan', OWNER), /Hasil pencarian/u)
  assert.match(await handler('rekap minggu ini', OWNER), /REKAP MINGGU/u); assert.match(await handler('insight', OWNER), /INSIGHT/u); assert.match(await handler('proyeksi', OWNER), /PROYEKSI/u); assert.match(await handler('status', OWNER), /STATUS KEUANGAN/u)
})

test('migration V3 mengonversi account lama, menjaga transaksi, idempotent, dan tidak menyentuh auth', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-v3-')); const filename = path.join(directory, 'old.db'); const backupDir = path.join(directory, 'backups'); const auth = path.join(directory, 'auth'); fs.mkdirSync(auth); fs.writeFileSync(path.join(auth, 'marker'), 'aman')
  const seed = openDatabase(filename, { skipBackup: true }); seed.insertTransaction(transaction({ messageId: 'old', account: 'bCa' })); seed.close()
  const old = new Database(filename); old.pragma('foreign_keys=OFF'); old.exec(`DROP TABLE account_ledger; DROP TABLE finance_audit_logs; DROP TABLE debt_payments; DROP TABLE debts; DROP TABLE goal_contributions; DROP TABLE financial_goals; DROP TABLE monthly_family_budgets; DROP TABLE financial_accounts; DELETE FROM schema_migrations WHERE version>=8;`); old.close()
  const db = openDatabase(filename, { backupDir, now: new Date('2026-08-18T01:02:03Z') }); assert.equal(db.getAppliedMigrations().length, 14); assert.equal(db.countActive(), 1); assert.equal(db.listFinancialAccounts().length, 1); assert.equal(db.listFinancialAccounts()[0].balance_initialized, 0); db.close()
  const second = openDatabase(filename, { backupDir }); assert.equal(second.migrationResult.applied.length, 0); second.close(); assert.equal(fs.readFileSync(path.join(auth, 'marker'), 'utf8'), 'aman'); assert.ok(fs.readdirSync(backupDir).some((name) => name.startsWith('pre-v3-migration-')))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
})

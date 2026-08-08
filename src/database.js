import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { runMigrations } from './migrations.js'

const TRANSACTION_TYPES = new Set(['expense', 'income', 'transfer'])

function assertTransaction(transaction) {
  if (!TRANSACTION_TYPES.has(transaction.transactionType)) throw new Error('Jenis transaksi tidak valid.')
  if (!Number.isSafeInteger(transaction.amount) || transaction.amount <= 0) throw new Error('Nominal transaksi tidak valid.')
}

function auditData(row) {
  if (!row) return null
  const safe = { ...row }
  delete safe.raw_message
  return safe
}

/** Membuka SQLite, menjalankan migration idempotent, dan menyiapkan repository. */
export function openDatabase(filename, options = {}) {
  fs.mkdirSync(path.dirname(filename), { recursive: true })
  const sqlite = new Database(filename)
  sqlite.pragma('journal_mode = WAL')
  sqlite.pragma('foreign_keys = ON')
  sqlite.pragma('busy_timeout = 5000')
  const migrationResult = runMigrations(sqlite, {
    backupDir: options.backupDir ?? path.join(path.dirname(filename), 'backups'),
    logger: options.logger,
    now: options.now,
    timezone: options.timezone,
    skipBackup: options.skipBackup,
  })

  const statements = {
    insert: sqlite.prepare(`INSERT OR IGNORE INTO transactions
      (message_id, sender_jid, sender_number, sender_name, description, amount, category,
       transaction_date, raw_message, created_at, transaction_type, account, source_account,
       destination_account, recurring_bill_id, updated_at)
      VALUES (@messageId, @senderJid, @senderNumber, @senderName, @description, @amount, @category,
       @transactionDate, @rawMessage, @createdAt, @transactionType, @account, @sourceAccount,
       @destinationAccount, @recurringBillId, @updatedAt)`),
    byMessageId: sqlite.prepare('SELECT * FROM transactions WHERE message_id = ?'),
    byId: sqlite.prepare('SELECT * FROM transactions WHERE id = ? AND deleted_at IS NULL'),
    byIdOwned: sqlite.prepare('SELECT * FROM transactions WHERE id = ? AND sender_number = ? AND deleted_at IS NULL'),
    audit: sqlite.prepare(`INSERT INTO transaction_audit_logs
      (transaction_id, action, old_data_json, new_data_json, changed_by, created_at) VALUES (?, ?, ?, ?, ?, ?)`),
    totals: sqlite.prepare(`SELECT COALESCE(SUM(amount), 0) AS total, COUNT(*) AS count
      FROM transactions WHERE deleted_at IS NULL AND transaction_type = 'expense' AND transaction_date >= ? AND transaction_date < ?`),
    financialTotals: sqlite.prepare(`SELECT
      COALESCE(SUM(CASE WHEN transaction_type = 'income' THEN amount ELSE 0 END), 0) AS income,
      COALESCE(SUM(CASE WHEN transaction_type = 'expense' THEN amount ELSE 0 END), 0) AS expense,
      SUM(CASE WHEN transaction_type = 'income' THEN 1 ELSE 0 END) AS income_count,
      SUM(CASE WHEN transaction_type = 'expense' THEN 1 ELSE 0 END) AS expense_count,
      SUM(CASE WHEN transaction_type = 'transfer' THEN 1 ELSE 0 END) AS transfer_count
      FROM transactions WHERE deleted_at IS NULL AND transaction_date >= ? AND transaction_date < ?`),
    categoryTotals: sqlite.prepare(`SELECT category, SUM(amount) AS total, COUNT(*) AS count
      FROM transactions WHERE deleted_at IS NULL AND transaction_type = 'expense' AND transaction_date >= ? AND transaction_date < ?
      GROUP BY category ORDER BY total DESC, category ASC`),
    topTransactions: sqlite.prepare(`SELECT * FROM transactions
      WHERE deleted_at IS NULL AND transaction_type = ? AND transaction_date >= ? AND transaction_date < ?
      ORDER BY amount DESC, id DESC LIMIT ?`),
    recorderTotals: sqlite.prepare(`SELECT sender_number, sender_name, SUM(amount) AS total, COUNT(*) AS count
      FROM transactions WHERE deleted_at IS NULL AND transaction_type = 'expense' AND transaction_date >= ? AND transaction_date < ?
      GROUP BY sender_number, sender_name ORDER BY count DESC, total DESC`),
    recentAll: sqlite.prepare(`SELECT * FROM transactions WHERE deleted_at IS NULL
      ORDER BY transaction_date DESC, id DESC LIMIT ?`),
    recentSender: sqlite.prepare(`SELECT * FROM transactions WHERE deleted_at IS NULL AND sender_number = ?
      ORDER BY transaction_date DESC, id DESC LIMIT ?`),
    lastOwned: sqlite.prepare(`SELECT * FROM transactions WHERE deleted_at IS NULL AND sender_number = ?
      ORDER BY transaction_date DESC, id DESC LIMIT 1`),
    softDeleteOwned: sqlite.prepare(`UPDATE transactions SET deleted_at = ?, updated_at = ?
      WHERE id = ? AND sender_number = ? AND deleted_at IS NULL`),
    countActive: sqlite.prepare('SELECT COUNT(*) AS count FROM transactions WHERE deleted_at IS NULL'),
  }

  const insertWithAudit = sqlite.transaction((transaction) => {
    const values = {
      transactionType: 'expense', account: 'Tidak Ditentukan', sourceAccount: null, destinationAccount: null,
      recurringBillId: null, updatedAt: null, ...transaction,
    }
    assertTransaction(values)
    const result = statements.insert.run(values)
    const row = statements.byMessageId.get(transaction.messageId)
    if (result.changes === 1) {
      statements.audit.run(row.id, 'create', null, JSON.stringify(auditData(row)), transaction.senderNumber, transaction.createdAt)
    }
    return { inserted: result.changes === 1, transaction: row }
  })

  const updateOwnedTransaction = sqlite.transaction((id, senderNumber, changes, changedAt) => {
    const old = statements.byIdOwned.get(id, senderNumber)
    if (!old) return null
    const allowed = ['amount', 'category', 'description', 'account', 'transaction_date']
    const entries = Object.entries(changes).filter(([key]) => allowed.includes(key))
    if (entries.length !== 1) throw new Error('Perubahan transaksi tidak valid.')
    const [field, value] = entries[0]
    if (field === 'amount' && (!Number.isSafeInteger(value) || value <= 0)) throw new Error('Nominal transaksi tidak valid.')
    sqlite.prepare(`UPDATE transactions SET ${field} = ?, updated_at = ? WHERE id = ? AND sender_number = ? AND deleted_at IS NULL`).run(value, changedAt, id, senderNumber)
    const updated = statements.byIdOwned.get(id, senderNumber)
    statements.audit.run(id, 'update', JSON.stringify(auditData(old)), JSON.stringify(auditData(updated)), senderNumber, changedAt)
    return updated
  })

  return {
    migrationResult,
    insertTransaction(transaction) {
      return insertWithAudit(transaction)
    },
    getTransaction(id) {
      return statements.byId.get(id) ?? null
    },
    getOwnedTransaction(id, senderNumber) {
      return statements.byIdOwned.get(id, senderNumber) ?? null
    },
    getSummary(start, end, topLimit = 5) {
      const recorders = statements.recorderTotals.all(start, end)
      return {
        ...statements.totals.get(start, end),
        categories: statements.categoryTotals.all(start, end),
        topTransactions: statements.topTransactions.all('expense', start, end, topLimit),
        topRecorder: recorders.length > 1 ? recorders[0] : null,
      }
    },
    getFinancialSummary(start, end, topLimit = 5) {
      const totals = statements.financialTotals.get(start, end)
      const recorders = statements.recorderTotals.all(start, end)
      return {
        ...totals,
        balance: totals.income - totals.expense,
        expenseCategories: statements.categoryTotals.all(start, end),
        topIncomes: statements.topTransactions.all('income', start, end, topLimit),
        topExpenses: statements.topTransactions.all('expense', start, end, topLimit),
        topRecorder: recorders.length > 1 ? recorders[0] : null,
      }
    },
    getTotals(start, end) {
      return statements.totals.get(start, end)
    },
    getRecent(limit = 10, senderNumber = null) {
      return senderNumber ? statements.recentSender.all(senderNumber, limit) : statements.recentAll.all(limit)
    },
    getLastOwned(senderNumber) {
      return statements.lastOwned.get(senderNumber) ?? null
    },
    getActiveOwned(id, senderNumber) {
      return statements.byIdOwned.get(id, senderNumber) ?? null
    },
    softDeleteOwned(id, senderNumber, deletedAt) {
      const old = statements.byIdOwned.get(id, senderNumber)
      if (!old) return false
      const changed = statements.softDeleteOwned.run(deletedAt, deletedAt, id, senderNumber).changes === 1
      if (changed) statements.audit.run(id, 'soft_delete', JSON.stringify(auditData(old)), null, senderNumber, deletedAt)
      return changed
    },
    updateOwnedTransaction(id, senderNumber, changes, changedAt) {
      return updateOwnedTransaction(id, senderNumber, changes, changedAt)
    },
    upsertBudget({ year, month, category, amount, createdBy, now }) {
      sqlite.prepare(`INSERT INTO budgets (year, month, category, amount, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(year, month, category) DO UPDATE SET amount=excluded.amount, updated_at=excluded.updated_at`).run(year, month, category, amount, createdBy, now, now)
      return this.getBudget(year, month, category)
    },
    getBudget(year, month, category) {
      return sqlite.prepare('SELECT * FROM budgets WHERE year=? AND month=? AND category=?').get(year, month, category) ?? null
    },
    deleteBudget(year, month, category) {
      return sqlite.prepare('DELETE FROM budgets WHERE year=? AND month=? AND category=?').run(year, month, category).changes === 1
    },
    listBudgets(year, month) {
      return sqlite.prepare(`SELECT b.*, COALESCE(SUM(t.amount),0) AS spent
        FROM budgets b LEFT JOIN transactions t ON t.category=b.category AND t.transaction_type='expense'
          AND t.deleted_at IS NULL AND t.transaction_date>=? AND t.transaction_date<?
        WHERE b.year=? AND b.month=? GROUP BY b.id ORDER BY b.category`).all(
        `${year}-${String(month).padStart(2, '0')}-01T00:00:00+07:00`,
        month === 12 ? `${year + 1}-01-01T00:00:00+07:00` : `${year}-${String(month + 1).padStart(2, '0')}-01T00:00:00+07:00`, year, month)
    },
    claimBudgetAlerts(year, month, category, sentAt) {
      const budget = this.listBudgets(year, month).find((item) => item.category === category)
      if (!budget) return []
      const percentage = budget.amount > 0 ? budget.spent / budget.amount * 100 : 0
      const claimed = []
      for (const threshold of [80, 100]) {
        if (percentage < threshold) continue
        const result = sqlite.prepare(`INSERT OR IGNORE INTO budget_alerts
          (year,month,category,threshold,sent_at) VALUES (?,?,?,?,?)`).run(year, month, category, threshold, sentAt)
        if (result.changes) claimed.push({ threshold, percentage, budget: budget.amount, spent: budget.spent })
      }
      return claimed
    },
    releaseBudgetAlert(year, month, category, threshold) {
      sqlite.prepare('DELETE FROM budget_alerts WHERE year=? AND month=? AND category=? AND threshold=?').run(year, month, category, threshold)
    },
    getAccountSummary(start, end) {
      return sqlite.prepare(`SELECT COALESCE(account,'Tidak Ditentukan') AS account, SUM(amount) AS total, COUNT(*) AS count
        FROM transactions WHERE deleted_at IS NULL AND transaction_type='expense' AND transaction_date>=? AND transaction_date<?
        GROUP BY account ORDER BY total DESC, account`).all(start, end)
    },
    createPendingAction({ senderNumber, actionType, transactionId = null, payload, expiresAt, createdAt }) {
      sqlite.prepare('DELETE FROM pending_actions WHERE sender_number=? AND action_type=?').run(senderNumber, actionType)
      const result = sqlite.prepare(`INSERT INTO pending_actions
        (sender_number,action_type,transaction_id,payload_json,expires_at,created_at) VALUES (?,?,?,?,?,?)`)
        .run(senderNumber, actionType, transactionId, JSON.stringify(payload), expiresAt, createdAt)
      return Number(result.lastInsertRowid)
    },
    getPendingAction(senderNumber, actionType, transactionId = null) {
      const row = sqlite.prepare(`SELECT * FROM pending_actions WHERE sender_number=? AND action_type=?
        AND (? IS NULL OR transaction_id=?) ORDER BY id DESC LIMIT 1`).get(senderNumber, actionType, transactionId, transactionId)
      return row ? { ...row, payload: JSON.parse(row.payload_json) } : null
    },
    deletePendingAction(id) {
      sqlite.prepare('DELETE FROM pending_actions WHERE id=?').run(id)
    },
    cleanupPendingActions(now) {
      return sqlite.prepare('DELETE FROM pending_actions WHERE expires_at<=?').run(now).changes
    },
    getCategoryTotals(start, end) {
      return statements.categoryTotals.all(start, end)
    },
    createRecurringBill(values) {
      const result = sqlite.prepare(`INSERT INTO recurring_bills
        (name,estimated_amount,due_day,category,account,is_active,created_by,created_at,updated_at)
        VALUES (@name,@estimatedAmount,@dueDay,@category,@account,1,@createdBy,@createdAt,@createdAt)`).run(values)
      return this.getRecurringBill(Number(result.lastInsertRowid))
    },
    getRecurringBill(id) {
      return sqlite.prepare('SELECT * FROM recurring_bills WHERE id=? AND deleted_at IS NULL').get(id) ?? null
    },
    listRecurringBills(activeOnly = false) {
      return sqlite.prepare(`SELECT * FROM recurring_bills WHERE deleted_at IS NULL ${activeOnly ? 'AND is_active=1' : ''} ORDER BY due_day,id`).all()
    },
    setRecurringBillActive(id, active, senderNumber, now) {
      return sqlite.prepare(`UPDATE recurring_bills SET is_active=?,updated_at=? WHERE id=? AND created_by=? AND deleted_at IS NULL`).run(active ? 1 : 0, now, id, senderNumber).changes === 1
    },
    deleteRecurringBill(id, senderNumber, now) {
      return sqlite.prepare('UPDATE recurring_bills SET deleted_at=?,updated_at=? WHERE id=? AND created_by=? AND deleted_at IS NULL').run(now, now, id, senderNumber).changes === 1
    },
    isRecurringBillPaid(id, year, month) {
      return Boolean(sqlite.prepare('SELECT 1 FROM recurring_bill_payments WHERE recurring_bill_id=? AND year=? AND month=?').get(id, year, month))
    },
    payRecurringBill({ bill, year, month, transaction, paidAt }) {
      return sqlite.transaction(() => {
        if (this.isRecurringBillPaid(bill.id, year, month)) return { inserted: false, reason: 'already_paid' }
        const inserted = insertWithAudit({ ...transaction, recurringBillId: bill.id })
        if (!inserted.inserted) return inserted
        sqlite.prepare(`INSERT INTO recurring_bill_payments
          (recurring_bill_id,year,month,transaction_id,paid_at) VALUES (?,?,?,?,?)`).run(bill.id, year, month, inserted.transaction.id, paidAt)
        return inserted
      })()
    },
    claimReminder(billId, year, month, recipientNumber, sentAt) {
      return sqlite.prepare(`INSERT OR IGNORE INTO recurring_bill_reminder_logs
        (recurring_bill_id,year,month,recipient_number,sent_at) VALUES (?,?,?,?,?)`).run(billId, year, month, recipientNumber, sentAt).changes === 1
    },
    releaseReminder(billId, year, month, recipientNumber) {
      sqlite.prepare('DELETE FROM recurring_bill_reminder_logs WHERE recurring_bill_id=? AND year=? AND month=? AND recipient_number=?').run(billId, year, month, recipientNumber)
    },
    claimScheduledReport(reportType, year, month, recipientNumber, sentAt) {
      return sqlite.prepare(`INSERT OR IGNORE INTO scheduled_report_logs
        (report_type,year,month,recipient_number,sent_at,status) VALUES (?,?,?,?,?,'pending')`).run(reportType, year, month, recipientNumber, sentAt).changes === 1
    },
    setScheduledReportStatus(reportType, year, month, recipientNumber, status, sentAt) {
      sqlite.prepare(`UPDATE scheduled_report_logs SET status=?,sent_at=?
        WHERE report_type=? AND year=? AND month=? AND recipient_number=?`).run(status, sentAt, reportType, year, month, recipientNumber)
    },
    releaseFailedScheduledReport(reportType, year, month, recipientNumber) {
      sqlite.prepare(`DELETE FROM scheduled_report_logs WHERE report_type=? AND year=? AND month=? AND recipient_number=? AND status!='sent'`).run(reportType, year, month, recipientNumber)
    },
    listTransactionsForExport(start = null, end = null) {
      return sqlite.prepare(`SELECT * FROM transactions WHERE (? IS NULL OR transaction_date>=?) AND (? IS NULL OR transaction_date<?)
        ORDER BY transaction_date,id`).all(start, start, end, end)
    },
    recordBackup({ backupType, filename, sizeBytes, status, createdAt }) {
      sqlite.prepare(`INSERT INTO backup_logs (backup_type,filename,size_bytes,status,created_at) VALUES (?,?,?,?,?)`)
        .run(backupType, path.basename(filename), sizeBytes, status, createdAt)
    },
    getLastBackup() {
      return sqlite.prepare('SELECT * FROM backup_logs ORDER BY id DESC LIMIT 1').get() ?? null
    },
    countActive() {
      return statements.countActive.get().count
    },
    ping() {
      return sqlite.prepare('SELECT 1 AS ok').get().ok === 1
    },
    getAppliedMigrations() {
      return sqlite.prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version').all()
    },
    async backupTo(destination) {
      fs.mkdirSync(path.dirname(destination), { recursive: true })
      await sqlite.backup(destination)
      return destination
    },
    close() {
      if (sqlite.open) sqlite.close()
    },
    raw: sqlite,
  }
}

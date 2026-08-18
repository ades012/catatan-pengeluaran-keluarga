import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { runMigrations } from './migrations.js'

const TRANSACTION_TYPES = new Set(['expense', 'income', 'transfer', 'adjustment', 'goal_transfer'])

function normalizeAccountName(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('id-ID')
}

function inferAccountType(name) {
  if (/cash|tunai|dompet/iu.test(name)) return 'cash'
  if (/gopay|dana|ovo|shopeepay/iu.test(name)) return 'ewallet'
  if (/kartu kredit/iu.test(name)) return 'credit_card'
  return 'bank'
}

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
  const allowNegativeBalance = options.allowNegativeBalance ?? true

  const statements = {
    insert: sqlite.prepare(`INSERT OR IGNORE INTO transactions
      (message_id, sender_jid, sender_number, sender_name, description, amount, category,
       transaction_date, raw_message, created_at, transaction_type, account, source_account,
       destination_account, recurring_bill_id, updated_at, quality_level, merchant)
      VALUES (@messageId, @senderJid, @senderNumber, @senderName, @description, @amount, @category,
       @transactionDate, @rawMessage, @createdAt, @transactionType, @account, @sourceAccount,
       @destinationAccount, @recurringBillId, @updatedAt, @qualityLevel, @merchant)`),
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
    accountByName: sqlite.prepare('SELECT * FROM financial_accounts WHERE normalized_name=? AND deleted_at IS NULL'),
    insertAccount: sqlite.prepare(`INSERT INTO financial_accounts
      (name,normalized_name,account_type,initial_balance,current_balance,currency,balance_initialized,is_active,created_by,created_at,updated_at)
      VALUES (?,?,?,0,0,'IDR',0,1,?,?,?)`),
    updateBalance: sqlite.prepare('UPDATE financial_accounts SET current_balance=?,updated_at=? WHERE id=?'),
    insertLedger: sqlite.prepare(`INSERT INTO account_ledger
      (account_id,transaction_id,entry_type,direction,amount,balance_after,reference_type,reference_id,description,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`),
    ledgerByTransaction: sqlite.prepare('SELECT * FROM account_ledger WHERE transaction_id=? ORDER BY id DESC'),
    deleteLedgerByTransaction: sqlite.prepare('DELETE FROM account_ledger WHERE transaction_id=?'),
    financeAudit: sqlite.prepare(`INSERT INTO finance_audit_logs
      (entity_type,entity_id,action,old_data_json,new_data_json,changed_by,created_at) VALUES (?,?,?,?,?,?,?)`),
  }

  function ensureAccount(name, createdBy, createdAt, accountType = null) {
    const normalized = normalizeAccountName(name)
    if (!normalized || normalized === 'tidak ditentukan') return null
    let account = statements.accountByName.get(normalized)
    if (account) return account
    const displayName = String(name).trim().replace(/\s+/g, ' ')
    const result = statements.insertAccount.run(displayName, normalized, accountType ?? inferAccountType(displayName), createdBy, createdAt, createdAt)
    account = statements.accountByName.get(normalized)
    statements.financeAudit.run('account', result.lastInsertRowid, 'create', null, JSON.stringify(account), createdBy, createdAt)
    return account
  }

  function addLedgerEntry({ accountName, transactionId = null, entryType, direction, amount, referenceType, referenceId = null, description, createdBy, createdAt }) {
    const account = ensureAccount(accountName, createdBy, createdAt)
    if (!account) return null
    const delta = direction === 'credit' ? amount : -amount
    const nextBalance = account.current_balance + delta
    if (!allowNegativeBalance && account.account_type !== 'credit_card' && nextBalance < 0) {
      throw new Error(`Saldo ${account.name} tidak cukup. Saldo saat ini ${account.current_balance}.`)
    }
    statements.updateBalance.run(nextBalance, createdAt, account.id)
    statements.insertLedger.run(account.id, transactionId, entryType, direction, amount, nextBalance, referenceType, referenceId, description, createdAt)
    return { account: { ...account, current_balance: nextBalance }, delta }
  }

  function applyTransactionLedger(row, source) {
    const common = { transactionId: row.id, amount: row.amount, referenceType: 'transaction', referenceId: row.id,
      description: row.description, createdBy: row.sender_number, createdAt: source.createdAt ?? row.created_at }
    if (row.transaction_type === 'expense') return [addLedgerEntry({ ...common, accountName: row.account, entryType: 'debit', direction: 'debit' })].filter(Boolean)
    if (row.transaction_type === 'income') return [addLedgerEntry({ ...common, accountName: row.account, entryType: 'credit', direction: 'credit' })].filter(Boolean)
    if (row.transaction_type === 'transfer') return [
      addLedgerEntry({ ...common, accountName: row.source_account, entryType: 'debit', direction: 'debit' }),
      addLedgerEntry({ ...common, accountName: row.destination_account, entryType: 'credit', direction: 'credit' }),
    ].filter(Boolean)
    if (row.transaction_type === 'adjustment') return [addLedgerEntry({ ...common, accountName: row.account, entryType: 'adjustment', direction: source.adjustmentDirection })].filter(Boolean)
    if (row.transaction_type === 'goal_transfer') return [
      addLedgerEntry({ ...common, accountName: row.source_account, entryType: 'debit', direction: 'debit' }),
      addLedgerEntry({ ...common, accountName: row.destination_account, entryType: 'credit', direction: 'credit' }),
    ].filter(Boolean)
    return []
  }

  function reverseTransactionLedger(transactionId, changedAt) {
    const entries = statements.ledgerByTransaction.all(transactionId)
    for (const entry of entries) {
      const account = sqlite.prepare('SELECT * FROM financial_accounts WHERE id=?').get(entry.account_id)
      const reversed = account.current_balance + (entry.direction === 'credit' ? -entry.amount : entry.amount)
      statements.updateBalance.run(reversed, changedAt, account.id)
    }
    statements.deleteLedgerByTransaction.run(transactionId)
  }

  const insertWithAudit = sqlite.transaction((transaction) => {
    const values = {
      transactionType: 'expense', account: 'Tidak Ditentukan', sourceAccount: null, destinationAccount: null,
      recurringBillId: null, updatedAt: null, qualityLevel: null, merchant: null, ...transaction,
    }
    assertTransaction(values)
    const result = statements.insert.run(values)
    const row = statements.byMessageId.get(transaction.messageId)
    if (result.changes === 1) {
      statements.audit.run(row.id, 'create', null, JSON.stringify(auditData(row)), transaction.senderNumber, transaction.createdAt)
      applyTransactionLedger(row, values)
      if (transaction.sourceType) sqlite.prepare(`INSERT INTO transaction_sources
        (transaction_id,source_type,source_message_id,source_hash,media_type,original_filename,external_reference,parser_version,confidence,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run(row.id, transaction.sourceType, transaction.sourceMessageId ?? transaction.messageId, transaction.sourceHash ?? null,
          transaction.mediaType ?? null, null, transaction.externalReference ?? null, transaction.parserVersion ?? 'v5', transaction.qualityLevel ?? 'high', transaction.createdAt)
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
    const previousLedger = statements.ledgerByTransaction.all(id)
    reverseTransactionLedger(id, changedAt)
    sqlite.prepare(`UPDATE transactions SET ${field} = ?, updated_at = ? WHERE id = ? AND sender_number = ? AND deleted_at IS NULL`).run(value, changedAt, id, senderNumber)
    const updated = statements.byIdOwned.get(id, senderNumber)
    applyTransactionLedger(updated, { createdAt: changedAt, adjustmentDirection: previousLedger[0]?.direction ?? 'credit' })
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
    softDeleteOwned: sqlite.transaction((id, senderNumber, deletedAt) => {
      const old = statements.byIdOwned.get(id, senderNumber)
      if (!old) return false
      reverseTransactionLedger(id, deletedAt)
      const changed = statements.softDeleteOwned.run(deletedAt, deletedAt, id, senderNumber).changes === 1
      if (changed) statements.audit.run(id, 'soft_delete', JSON.stringify(auditData(old)), null, senderNumber, deletedAt)
      return changed
    }),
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
    createFinancialAccount({ name, accountType, createdBy, createdAt }) {
      return sqlite.transaction(() => {
        const normalized = normalizeAccountName(name)
        if (!normalized || !['cash', 'bank', 'ewallet', 'credit_card', 'other'].includes(accountType)) throw new Error('Nama atau jenis akun tidak valid.')
        if (statements.accountByName.get(normalized)) throw new Error('Akun dengan nama tersebut sudah tersedia.')
        return ensureAccount(name, createdBy, createdAt, accountType)
      })()
    },
    resolveAccountName(name) {
      return statements.accountByName.get(normalizeAccountName(name))?.name ?? null
    },
    getFinancialAccount(name) {
      return statements.accountByName.get(normalizeAccountName(name)) ?? null
    },
    listFinancialAccounts(activeOnly = true) {
      return sqlite.prepare(`SELECT * FROM financial_accounts WHERE deleted_at IS NULL ${activeOnly ? 'AND is_active=1' : ''} ORDER BY current_balance DESC,name`).all()
    },
    setAccountBalance({ name, targetBalance, sender, messageId, now, transactionDate }) {
      return sqlite.transaction(() => {
        const account = statements.accountByName.get(normalizeAccountName(name))
        if (!account) throw new Error('Akun tidak ditemukan.')
        if (!Number.isSafeInteger(targetBalance)) throw new Error('Saldo tidak valid.')
        const delta = targetBalance - account.current_balance
        if (delta === 0) return { account, delta: 0, transaction: null }
        const direction = delta > 0 ? 'credit' : 'debit'
        const historical = account.created_by === 'migration' || account.balance_initialized ? 1 : sqlite.prepare(`SELECT COUNT(1) AS count FROM transactions WHERE deleted_at IS NULL AND
          (lower(trim(account))=? OR lower(trim(source_account))=? OR lower(trim(destination_account))=?)`).get(account.normalized_name, account.normalized_name, account.normalized_name).count
        let transaction = null
        if (historical > 0) {
          const result = insertWithAudit({ messageId, senderJid: sender.jid, senderNumber: sender.number, senderName: sender.name,
            description: `Penyesuaian saldo ${account.name}`, amount: Math.abs(delta), category: 'Penyesuaian Saldo',
            transactionDate, rawMessage: null, createdAt: now, transactionType: 'adjustment', account: account.name,
            sourceAccount: null, destinationAccount: null, adjustmentDirection: direction })
          transaction = result.transaction
        } else {
          addLedgerEntry({ accountName: account.name, entryType: 'adjustment', direction, amount: Math.abs(delta), referenceType: 'account_initialization',
            referenceId: account.id, description: `Kalibrasi awal ${account.name}`, createdBy: sender.number, createdAt: now })
        }
        sqlite.prepare('UPDATE financial_accounts SET initial_balance=?,balance_initialized=1,updated_at=? WHERE id=?').run(historical > 0 ? account.initial_balance : targetBalance, now, account.id)
        const updated = statements.accountByName.get(account.normalized_name)
        statements.financeAudit.run('account', account.id, 'adjustment', JSON.stringify(account), JSON.stringify(updated), sender.number, now)
        return { account: updated, delta, transaction }
      })()
    },
    rebuildAccountBalances({ changedBy, now }) {
      return sqlite.transaction(() => {
        const corrections = []
        for (const account of sqlite.prepare('SELECT * FROM financial_accounts WHERE deleted_at IS NULL').all()) {
          const calculated = sqlite.prepare(`SELECT COALESCE(SUM(CASE WHEN direction='credit' THEN amount ELSE -amount END),0) AS balance FROM account_ledger WHERE account_id=?`).get(account.id).balance
          if (calculated !== account.current_balance) {
            statements.updateBalance.run(calculated, now, account.id)
            corrections.push({ name: account.name, before: account.current_balance, after: calculated })
          }
        }
        statements.financeAudit.run('account', null, 'rebuild_balance', null, JSON.stringify({ corrections }), changedBy, now)
        return { checked: sqlite.prepare('SELECT COUNT(1) count FROM financial_accounts WHERE deleted_at IS NULL').get().count, corrections }
      })()
    },
    createDebt({ type, personName, description, amount, dueDate = null, createdBy, now }) {
      return sqlite.transaction(() => {
        if (!['debt', 'receivable'].includes(type) || !Number.isSafeInteger(amount) || amount <= 0) throw new Error('Data utang/piutang tidak valid.')
        const result = sqlite.prepare(`INSERT INTO debts
          (type,person_name,description,original_amount,remaining_amount,due_date,status,created_by,created_at,updated_at)
          VALUES (?,?,?,?,?,?,'active',?,?,?)`).run(type, personName, description, amount, amount, dueDate, createdBy, now, now)
        const row = sqlite.prepare('SELECT * FROM debts WHERE id=?').get(result.lastInsertRowid)
        statements.financeAudit.run('debt', row.id, 'create', null, JSON.stringify(row), createdBy, now)
        return row
      })()
    },
    getDebt(id, type = null) {
      return sqlite.prepare('SELECT * FROM debts WHERE id=? AND deleted_at IS NULL AND (? IS NULL OR type=?)').get(id, type, type) ?? null
    },
    listDebts(type) {
      return sqlite.prepare(`SELECT * FROM debts WHERE type=? AND deleted_at IS NULL AND status IN ('active','partial') ORDER BY due_date IS NULL,due_date,id`).all(type)
    },
    getDebtPayments(id) {
      return sqlite.prepare('SELECT * FROM debt_payments WHERE debt_id=? ORDER BY id').all(id)
    },
    payDebt({ debtId, amount, account, sender, messageId, now, transactionDate }) {
      return sqlite.transaction(() => {
        const debt = sqlite.prepare('SELECT * FROM debts WHERE id=? AND deleted_at IS NULL').get(debtId)
        if (!debt || !['active', 'partial'].includes(debt.status)) throw new Error('Utang/piutang tidak aktif.')
        if (!Number.isSafeInteger(amount) || amount <= 0 || amount > debt.remaining_amount) throw new Error('Nominal melebihi sisa yang belum dibayar.')
        const transactionType = debt.type === 'debt' ? 'expense' : 'income'
        const category = debt.type === 'debt' ? 'Cicilan & Utang' : 'Pengembalian Dana'
        const result = insertWithAudit({ messageId, senderJid: sender.jid, senderNumber: sender.number, senderName: sender.name,
          description: debt.type === 'debt' ? `Bayar utang ${debt.person_name}` : `Terima piutang ${debt.person_name}`,
          amount, category, transactionDate, rawMessage: null, createdAt: now, transactionType, account,
          sourceAccount: null, destinationAccount: null })
        if (!result.inserted) return { inserted: false }
        const remaining = debt.remaining_amount - amount; const status = remaining === 0 ? 'paid' : 'partial'
        sqlite.prepare('UPDATE debts SET remaining_amount=?,status=?,updated_at=?,settled_at=? WHERE id=?').run(remaining, status, now, remaining === 0 ? now : null, debt.id)
        sqlite.prepare(`INSERT INTO debt_payments (debt_id,amount,account,transaction_id,notes,created_by,created_at) VALUES (?,?,?,?,?,?,?)`)
          .run(debt.id, amount, account, result.transaction.id, null, sender.number, now)
        const updated = sqlite.prepare('SELECT * FROM debts WHERE id=?').get(debt.id)
        statements.financeAudit.run('debt', debt.id, debt.type === 'debt' ? 'payment' : 'receipt', JSON.stringify(debt), JSON.stringify(updated), sender.number, now)
        return { inserted: true, debt: updated, transaction: result.transaction }
      })()
    },
    softDeleteDebt(id, type, senderNumber, now) {
      return sqlite.transaction(() => {
        const old = sqlite.prepare('SELECT * FROM debts WHERE id=? AND type=? AND created_by=? AND deleted_at IS NULL').get(id, type, senderNumber)
        if (!old) return false
        sqlite.prepare("UPDATE debts SET deleted_at=?,status='cancelled',updated_at=? WHERE id=?").run(now, now, id)
        statements.financeAudit.run('debt', id, 'soft_delete', JSON.stringify(old), null, senderNumber, now)
        return true
      })()
    },
    createGoal({ name, targetAmount, targetDate = null, createdBy, now }) {
      return sqlite.transaction(() => {
        const result = sqlite.prepare(`INSERT INTO financial_goals
          (name,target_amount,current_amount,target_date,status,created_by,created_at,updated_at) VALUES (?,?,0,?,'active',?,?,?)`)
          .run(name, targetAmount, targetDate, createdBy, now, now)
        const row = sqlite.prepare('SELECT * FROM financial_goals WHERE id=?').get(result.lastInsertRowid)
        statements.financeAudit.run('goal', row.id, 'create', null, JSON.stringify(row), createdBy, now)
        return row
      })()
    },
    getGoal(id) {
      return sqlite.prepare('SELECT * FROM financial_goals WHERE id=? AND deleted_at IS NULL').get(id) ?? null
    },
    findGoal(name) {
      return sqlite.prepare("SELECT * FROM financial_goals WHERE lower(name)=lower(?) AND deleted_at IS NULL AND status='active' ORDER BY id DESC LIMIT 1").get(name) ?? null
    },
    listGoals(activeOnly = true) {
      return sqlite.prepare(`SELECT * FROM financial_goals WHERE deleted_at IS NULL ${activeOnly ? "AND status IN ('active','completed')" : ''} ORDER BY status='active' DESC,id`).all()
    },
    linkGoalAccount(id, accountName, senderNumber, now) {
      const account = statements.accountByName.get(normalizeAccountName(accountName)); if (!account) return null
      const changed = sqlite.prepare('UPDATE financial_goals SET linked_account_id=?,updated_at=? WHERE id=? AND created_by=? AND deleted_at IS NULL').run(account.id, now, id, senderNumber)
      return changed.changes ? this.getGoal(id) : null
    },
    contributeGoal({ goalId, amount, sourceAccount = null, sender, messageId, now, transactionDate }) {
      return sqlite.transaction(() => {
        const goal = sqlite.prepare("SELECT * FROM financial_goals WHERE id=? AND deleted_at IS NULL AND status='active'").get(goalId)
        if (!goal) throw new Error('Target aktif tidak ditemukan.')
        let transaction = null
        if (sourceAccount) {
          const destination = goal.linked_account_id ? sqlite.prepare('SELECT * FROM financial_accounts WHERE id=?').get(goal.linked_account_id)?.name : null
          const result = insertWithAudit({ messageId, senderJid: sender.jid, senderNumber: sender.number, senderName: sender.name,
            description: `Tabungan ${goal.name}`, amount, category: 'Transfer Target', transactionDate, rawMessage: null, createdAt: now,
            transactionType: 'goal_transfer', account: null, sourceAccount, destinationAccount: destination })
          transaction = result.transaction
        }
        const currentAmount = goal.current_amount + amount; const completed = currentAmount >= goal.target_amount
        sqlite.prepare(`UPDATE financial_goals SET current_amount=?,status=?,completed_at=?,updated_at=? WHERE id=?`)
          .run(currentAmount, completed ? 'completed' : 'active', completed ? now : null, now, goal.id)
        const contribution = sqlite.prepare(`INSERT INTO goal_contributions
          (goal_id,amount,source_account,transaction_id,notes,created_by,created_at) VALUES (?,?,?,?,?,?,?)`)
          .run(goal.id, amount, sourceAccount, transaction?.id ?? null, null, sender.number, now)
        const updated = sqlite.prepare('SELECT * FROM financial_goals WHERE id=?').get(goal.id)
        statements.financeAudit.run('goal', goal.id, 'contribution', JSON.stringify(goal), JSON.stringify(updated), sender.number, now)
        return { goal: updated, contributionId: Number(contribution.lastInsertRowid), transaction, justCompleted: completed && !goal.completion_notified }
      })()
    },
    markGoalCompletionNotified(id) {
      return sqlite.prepare('UPDATE financial_goals SET completion_notified=1 WHERE id=? AND completion_notified=0').run(id).changes === 1
    },
    upsertFamilyBudget({ year, month, amount, createdBy, now }) {
      return sqlite.transaction(() => {
        sqlite.prepare(`INSERT INTO monthly_family_budgets (year,month,amount,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?)
          ON CONFLICT(year,month) DO UPDATE SET amount=excluded.amount,updated_at=excluded.updated_at`).run(year, month, amount, createdBy, now, now)
        const row = sqlite.prepare('SELECT * FROM monthly_family_budgets WHERE year=? AND month=?').get(year, month)
        statements.financeAudit.run('family_budget', row.id, 'upsert', null, JSON.stringify(row), createdBy, now)
        return row
      })()
    },
    getFamilyBudget(year, month) {
      return sqlite.prepare('SELECT * FROM monthly_family_budgets WHERE year=? AND month=?').get(year, month) ?? null
    },
    searchTransactions(filters, limit = 10, offset = 0) {
      const clauses = ['deleted_at IS NULL']; const params = []
      if (filters.term) { clauses.push('(lower(description) LIKE ? OR lower(category) LIKE ? OR lower(COALESCE(account,\'\')) LIKE ?)'); const term = `%${filters.term.toLocaleLowerCase('id-ID')}%`; params.push(term, term, term) }
      if (filters.category) { clauses.push('lower(category)=?'); params.push(filters.category.toLocaleLowerCase('id-ID')) }
      if (filters.account) { clauses.push('lower(COALESCE(account,\'\'))=?'); params.push(filters.account.toLocaleLowerCase('id-ID')) }
      if (filters.senderName) { clauses.push('lower(COALESCE(sender_name,\'\'))=?'); params.push(filters.senderName.toLocaleLowerCase('id-ID')) }
      if (filters.start) { clauses.push('transaction_date>=?'); params.push(filters.start) }
      if (filters.end) { clauses.push('transaction_date<?'); params.push(filters.end) }
      if (filters.minAmount != null) { clauses.push(`amount${filters.minInclusive === false ? '>' : '>='}?`); params.push(filters.minAmount) }
      if (filters.maxAmount != null) { clauses.push(`amount${filters.maxInclusive === false ? '<' : '<='}?`); params.push(filters.maxAmount) }
      const where = clauses.join(' AND ')
      const total = sqlite.prepare(`SELECT COUNT(1) count FROM transactions WHERE ${where}`).get(...params).count
      const rows = sqlite.prepare(`SELECT * FROM transactions WHERE ${where} ORDER BY transaction_date DESC,id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset)
      return { rows, total }
    },
    getDailyExpenseTotals(start, end) {
      return sqlite.prepare(`SELECT substr(transaction_date,1,10) day,SUM(amount) total FROM transactions
        WHERE deleted_at IS NULL AND transaction_type='expense' AND transaction_date>=? AND transaction_date<? GROUP BY day ORDER BY total DESC`).all(start, end)
    },
    addTransactionSource({ transactionId, sourceType, sourceMessageId = null, sourceHash = null, mediaType = null, originalFilename = null, externalReference = null, parserVersion = 'v5', confidence = null, createdAt }) {
      const result = sqlite.prepare(`INSERT INTO transaction_sources
        (transaction_id,source_type,source_message_id,source_hash,media_type,original_filename,external_reference,parser_version,confidence,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run(transactionId, sourceType, sourceMessageId, sourceHash, mediaType, originalFilename ? path.basename(originalFilename) : null, externalReference, parserVersion, confidence, createdAt)
      return sqlite.prepare('SELECT * FROM transaction_sources WHERE id=?').get(result.lastInsertRowid)
    },
    getTransactionSources(transactionId) {
      return sqlite.prepare('SELECT * FROM transaction_sources WHERE transaction_id=? ORDER BY id').all(transactionId)
    },
    findExactSourceDuplicate({ sourceMessageId = null, sourceHash = null, externalReference = null }) {
      if (!sourceMessageId && !sourceHash && !externalReference) return null
      return sqlite.prepare(`SELECT t.* FROM transaction_sources s JOIN transactions t ON t.id=s.transaction_id
        WHERE t.deleted_at IS NULL AND ((? IS NOT NULL AND s.source_message_id=?) OR (? IS NOT NULL AND s.source_hash=?) OR (? IS NOT NULL AND s.external_reference=?))
        ORDER BY t.id DESC LIMIT 1`).get(sourceMessageId, sourceMessageId, sourceHash, sourceHash, externalReference, externalReference) ?? null
    },
    findDuplicateCandidates(amount, start, end, senderNumber = null) {
      return sqlite.prepare(`SELECT * FROM transactions WHERE deleted_at IS NULL AND amount=? AND transaction_date>=? AND transaction_date<=?
        AND (? IS NULL OR sender_number=?) ORDER BY id DESC LIMIT 20`).all(amount, start, end, senderNumber, senderNumber)
    },
    createInbox({ senderNumber, sourceType, sourceMessageId = null, extractedData, sourceHash = null, mediaType = null, archiveRelativePath = null, expiresAt = null, createdAt }) {
      const result = sqlite.prepare(`INSERT INTO transaction_inbox
        (sender_number,source_type,source_message_id,extracted_data_json,source_hash,media_type,archive_relative_path,status,expires_at,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,'pending',?,?,?)`).run(senderNumber, sourceType, sourceMessageId, JSON.stringify(extractedData), sourceHash, mediaType, archiveRelativePath, expiresAt, createdAt, createdAt)
      return this.getInbox(Number(result.lastInsertRowid), senderNumber)
    },
    getInbox(id, senderNumber = null) {
      const row = sqlite.prepare('SELECT * FROM transaction_inbox WHERE id=? AND (? IS NULL OR sender_number=?)').get(id, senderNumber, senderNumber)
      if (!row) return null
      try { return { ...row, extractedData: JSON.parse(row.extracted_data_json) } } catch { return { ...row, extractedData: {} } }
    },
    getLatestPendingInbox(senderNumber) {
      const row = sqlite.prepare("SELECT id FROM transaction_inbox WHERE sender_number=? AND status='pending' ORDER BY id DESC LIMIT 1").get(senderNumber)
      return row ? this.getInbox(row.id, senderNumber) : null
    },
    findPendingInboxDuplicate(senderNumber, sourceMessageId = null, sourceHash = null) {
      const row = sqlite.prepare(`SELECT id FROM transaction_inbox WHERE sender_number=? AND status='pending'
        AND ((? IS NOT NULL AND source_message_id=?) OR (? IS NOT NULL AND source_hash=?)) ORDER BY id DESC LIMIT 1`)
        .get(senderNumber, sourceMessageId, sourceMessageId, sourceHash, sourceHash)
      return row ? this.getInbox(row.id, senderNumber) : null
    },
    listInbox(senderNumber, { all = false, limit = 20 } = {}) {
      const rows = all
        ? sqlite.prepare("SELECT id FROM transaction_inbox WHERE status='pending' ORDER BY id DESC LIMIT ?").all(limit)
        : sqlite.prepare("SELECT id FROM transaction_inbox WHERE sender_number=? AND status='pending' ORDER BY id DESC LIMIT ?").all(senderNumber, limit)
      return rows.map((row) => this.getInbox(row.id))
    },
    updateInboxData(id, senderNumber, extractedData, now, sourceType = null) {
      if (sourceType !== null && !['receipt', 'screenshot', 'voice', 'bank_notification', 'csv_import'].includes(sourceType)) throw new Error('Tipe sumber inbox tidak valid.')
      const result = sqlite.prepare("UPDATE transaction_inbox SET extracted_data_json=?,source_type=COALESCE(?,source_type),updated_at=? WHERE id=? AND sender_number=? AND status='pending'")
        .run(JSON.stringify(extractedData), sourceType, now, id, senderNumber)
      return result.changes ? this.getInbox(id, senderNumber) : null
    },
    setInboxStatus(id, senderNumber, status, now) {
      if (!['confirmed', 'cancelled', 'duplicate', 'expired'].includes(status)) throw new Error('Status inbox tidak valid.')
      return sqlite.prepare("UPDATE transaction_inbox SET status=?,updated_at=? WHERE id=? AND sender_number=? AND status='pending'").run(status, now, id, senderNumber).changes === 1
    },
    confirmInbox({ id, sender, messageId, now, transactionDate, force = false }) {
      return sqlite.transaction(() => {
        const inbox = this.getInbox(id, sender.number)
        if (!inbox || inbox.status !== 'pending' || (inbox.expires_at && inbox.expires_at <= now)) return { inserted: false, reason: 'unavailable' }
        const data = inbox.extractedData
        if (!force && data.possibleDuplicateId) return { inserted: false, reason: 'possible_duplicate', duplicateId: data.possibleDuplicateId }
        const result = insertWithAudit({ messageId, senderJid: sender.jid, senderNumber: sender.number, senderName: sender.name,
          description: data.description, amount: data.amount, category: data.category, transactionDate: data.transactionDate || transactionDate,
          rawMessage: null, createdAt: now, transactionType: data.transactionType || 'expense', account: data.account || 'Tidak Ditentukan',
          sourceAccount: data.sourceAccount || null, destinationAccount: data.destinationAccount || null, qualityLevel: data.qualityLevel || 'low', merchant: data.merchant || null })
        if (!result.inserted) return { inserted: false, reason: 'duplicate_message', transaction: result.transaction }
        this.addTransactionSource({ transactionId: result.transaction.id, sourceType: inbox.source_type, sourceMessageId: inbox.source_message_id,
          sourceHash: inbox.source_hash, mediaType: inbox.media_type, externalReference: data.externalReference || null, parserVersion: 'v5', confidence: data.qualityLevel || 'low', createdAt: now })
        if (inbox.archive_relative_path) sqlite.prepare(`INSERT INTO transaction_attachments
          (transaction_id,file_id,media_type,relative_path,sha256,created_at) VALUES (?,?,?,?,?,?)`)
          .run(result.transaction.id, path.parse(inbox.archive_relative_path).name, inbox.media_type, inbox.archive_relative_path, inbox.source_hash, now)
        sqlite.prepare("UPDATE transaction_inbox SET status='confirmed',updated_at=? WHERE id=?").run(now, inbox.id)
        return result
      })()
    },
    importTransactionsAtomic({ items, sender, messageIdPrefix, sourceMessageId, now, sourceType = 'csv_import' }) {
      return sqlite.transaction(() => items.map((item, index) => {
        const result = insertWithAudit({ ...item, messageId: `${messageIdPrefix}:${index}`, senderJid: sender.jid, senderNumber: sender.number,
          senderName: sender.name, rawMessage: null, createdAt: now, account: item.account || 'Tidak Ditentukan' })
        if (!result.inserted) throw new Error('Import mengandung transaksi duplikat.')
        this.addTransactionSource({ transactionId: result.transaction.id, sourceType, sourceMessageId, parserVersion: 'v5', confidence: 'medium', createdAt: now })
        return result.transaction
      }))()
    },
    cleanupInbox(now, retentionCutoff) {
      sqlite.prepare("UPDATE transaction_inbox SET status='expired',updated_at=? WHERE status='pending' AND expires_at IS NOT NULL AND expires_at<=?").run(now, now)
      return sqlite.prepare("DELETE FROM transaction_inbox WHERE status!='pending' AND updated_at<?").run(retentionCutoff).changes
    },
    listAttachments(transactionId) {
      return sqlite.prepare('SELECT * FROM transaction_attachments WHERE transaction_id=? ORDER BY id').all(transactionId)
    },
    getDashboardOverview(start, end) {
      const summary = this.getFinancialSummary(start, end)
      const accountTotal = sqlite.prepare('SELECT COALESCE(SUM(current_balance),0) total FROM financial_accounts WHERE deleted_at IS NULL AND is_active=1').get().total
      const debts = sqlite.prepare("SELECT type,COALESCE(SUM(remaining_amount),0) total FROM debts WHERE deleted_at IS NULL AND status IN ('active','partial') GROUP BY type").all()
      return { ...summary, accountTotal, debt: debts.find((row) => row.type === 'debt')?.total ?? 0, receivable: debts.find((row) => row.type === 'receivable')?.total ?? 0 }
    },
    reconcileAccounts() {
      return sqlite.prepare(`SELECT a.*,
        COALESCE((SELECT SUM(CASE WHEN l.direction='credit' THEN l.amount ELSE -l.amount END) FROM account_ledger l WHERE l.account_id=a.id),0) ledger_balance,
        (SELECT COUNT(*) FROM transactions t JOIN transaction_sources s ON s.transaction_id=t.id WHERE t.deleted_at IS NULL AND (lower(t.account)=a.normalized_name OR lower(t.source_account)=a.normalized_name) AND s.source_type IN ('receipt','screenshot','bank_notification','csv_import') AND t.id IN (SELECT transaction_id FROM transaction_sources GROUP BY transaction_id HAVING COUNT(*)>1)) possible_duplicates
        FROM financial_accounts a WHERE a.deleted_at IS NULL ORDER BY a.name`).all()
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

import Database from 'better-sqlite3'

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id TEXT UNIQUE NOT NULL,
    sender_jid TEXT NOT NULL,
    sender_number TEXT NOT NULL,
    sender_name TEXT,
    description TEXT NOT NULL CHECK (length(trim(description)) > 0),
    amount INTEGER NOT NULL CHECK (amount > 0),
    category TEXT NOT NULL,
    transaction_date TEXT NOT NULL,
    raw_message TEXT,
    created_at TEXT NOT NULL,
    deleted_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(transaction_date);
  CREATE INDEX IF NOT EXISTS idx_transactions_category ON transactions(category);
  CREATE INDEX IF NOT EXISTS idx_transactions_sender ON transactions(sender_number);
  CREATE INDEX IF NOT EXISTS idx_transactions_date_category ON transactions(transaction_date, category);
`

/** Membuka SQLite, mengaktifkan pragma keselamatan, dan menyiapkan query. */
export function openDatabase(filename) {
  const sqlite = new Database(filename)
  sqlite.pragma('journal_mode = WAL')
  sqlite.pragma('foreign_keys = ON')
  sqlite.pragma('busy_timeout = 5000')
  sqlite.exec(SCHEMA)

  const statements = {
    insert: sqlite.prepare(`INSERT OR IGNORE INTO transactions
      (message_id, sender_jid, sender_number, sender_name, description, amount, category, transaction_date, raw_message, created_at)
      VALUES (@messageId, @senderJid, @senderNumber, @senderName, @description, @amount, @category, @transactionDate, @rawMessage, @createdAt)`),
    byMessageId: sqlite.prepare('SELECT * FROM transactions WHERE message_id = ?'),
    totals: sqlite.prepare(`SELECT COALESCE(SUM(amount), 0) AS total, COUNT(*) AS count
      FROM transactions WHERE deleted_at IS NULL AND transaction_date >= ? AND transaction_date < ?`),
    categoryTotals: sqlite.prepare(`SELECT category, SUM(amount) AS total, COUNT(*) AS count
      FROM transactions WHERE deleted_at IS NULL AND transaction_date >= ? AND transaction_date < ?
      GROUP BY category ORDER BY total DESC, category ASC`),
    topTransactions: sqlite.prepare(`SELECT id, description, amount, category, sender_name, sender_number, transaction_date
      FROM transactions WHERE deleted_at IS NULL AND transaction_date >= ? AND transaction_date < ?
      ORDER BY amount DESC, id DESC LIMIT ?`),
    recorderTotals: sqlite.prepare(`SELECT sender_number, sender_name, SUM(amount) AS total, COUNT(*) AS count
      FROM transactions WHERE deleted_at IS NULL AND transaction_date >= ? AND transaction_date < ?
      GROUP BY sender_number, sender_name ORDER BY count DESC, total DESC`),
    recentAll: sqlite.prepare(`SELECT id, description, amount, category, sender_name, sender_number, transaction_date
      FROM transactions WHERE deleted_at IS NULL ORDER BY transaction_date DESC, id DESC LIMIT ?`),
    recentSender: sqlite.prepare(`SELECT id, description, amount, category, sender_name, sender_number, transaction_date
      FROM transactions WHERE deleted_at IS NULL AND sender_number = ? ORDER BY transaction_date DESC, id DESC LIMIT ?`),
    lastOwned: sqlite.prepare(`SELECT * FROM transactions WHERE deleted_at IS NULL AND sender_number = ?
      ORDER BY transaction_date DESC, id DESC LIMIT 1`),
    softDeleteOwned: sqlite.prepare(`UPDATE transactions SET deleted_at = ?
      WHERE id = ? AND sender_number = ? AND deleted_at IS NULL`),
    activeByIdOwned: sqlite.prepare('SELECT * FROM transactions WHERE id = ? AND sender_number = ? AND deleted_at IS NULL'),
    countActive: sqlite.prepare('SELECT COUNT(*) AS count FROM transactions WHERE deleted_at IS NULL'),
  }

  return {
    insertTransaction(transaction) {
      const result = statements.insert.run(transaction)
      if (result.changes === 0) return { inserted: false, transaction: statements.byMessageId.get(transaction.messageId) }
      return { inserted: true, transaction: statements.byMessageId.get(transaction.messageId) }
    },
    getSummary(start, end, topLimit = 5) {
      const recorders = statements.recorderTotals.all(start, end)
      return {
        ...statements.totals.get(start, end),
        categories: statements.categoryTotals.all(start, end),
        topTransactions: statements.topTransactions.all(start, end, topLimit),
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
      return statements.activeByIdOwned.get(id, senderNumber) ?? null
    },
    softDeleteOwned(id, senderNumber, deletedAt) {
      return statements.softDeleteOwned.run(deletedAt, id, senderNumber).changes === 1
    },
    countActive() {
      return statements.countActive.get().count
    },
    ping() {
      return sqlite.prepare('SELECT 1 AS ok').get().ok === 1
    },
    close() {
      if (sqlite.open) sqlite.close()
    },
    raw: sqlite,
  }
}

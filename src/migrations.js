import fs from 'node:fs'
import path from 'node:path'

function tableExists(sqlite, table) {
  return Boolean(sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table))
}

function columnExists(sqlite, table, column) {
  return sqlite.pragma(`table_info(${table})`).some((item) => item.name === column)
}

function timestampForFilename(date, timezone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]))
  return `${parts.year}${parts.month}${parts.day}-${parts.hour}${parts.minute}${parts.second}`
}

/** Membuat snapshot konsisten dengan SQLite VACUUM INTO sebelum migration. */
export function createPreMigrationBackup(sqlite, backupDir, { now = new Date(), timezone = 'Asia/Jakarta' } = {}) {
  fs.mkdirSync(backupDir, { recursive: true })
  const base = `pre-migration-${timestampForFilename(now, timezone)}`
  let destination = path.join(backupDir, `${base}.db`)
  let suffix = 1
  while (fs.existsSync(destination)) destination = path.join(backupDir, `${base}-${suffix++}.db`)
  sqlite.prepare('VACUUM INTO ?').run(destination)

  const Database = sqlite.constructor
  const check = new Database(destination, { readonly: true, fileMustExist: true })
  try {
    const integrity = check.pragma('integrity_check', { simple: true })
    check.prepare('SELECT 1 AS ok').get()
    if (integrity !== 'ok') throw new Error(`Integrity check backup gagal: ${integrity}`)
  } finally {
    check.close()
  }
  return { destination, sizeBytes: fs.statSync(destination).size }
}

const MIGRATIONS = [
  {
    version: 1,
    name: '001_initial_existing_schema',
    up(sqlite) {
      sqlite.exec(`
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
      `)
    },
  },
  {
    version: 2,
    name: '002_transaction_types_and_accounts',
    up(sqlite) {
      const columns = [
        ['transaction_type', "TEXT NOT NULL DEFAULT 'expense'"],
        ['account', 'TEXT'],
        ['updated_at', 'TEXT'],
        ['source_account', 'TEXT'],
        ['destination_account', 'TEXT'],
        ['recurring_bill_id', 'INTEGER'],
      ]
      for (const [name, definition] of columns) {
        if (!columnExists(sqlite, 'transactions', name)) sqlite.exec(`ALTER TABLE transactions ADD COLUMN ${name} ${definition}`)
      }
      sqlite.prepare("UPDATE transactions SET transaction_type = 'expense' WHERE transaction_type IS NULL OR transaction_type = ''").run()
      sqlite.prepare("UPDATE transactions SET account = 'Tidak Ditentukan' WHERE account IS NULL OR trim(account) = ''").run()
      sqlite.exec(`
        CREATE INDEX IF NOT EXISTS idx_transactions_type_date ON transactions(transaction_type, transaction_date);
        CREATE INDEX IF NOT EXISTS idx_transactions_account_date ON transactions(account, transaction_date);
      `)
    },
  },
  {
    version: 3,
    name: '003_budgets',
    up(sqlite) {
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS budgets (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          year INTEGER NOT NULL,
          month INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
          category TEXT NOT NULL,
          amount INTEGER NOT NULL CHECK (amount > 0),
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(year, month, category)
        );
        CREATE TABLE IF NOT EXISTS budget_alerts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          year INTEGER NOT NULL,
          month INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
          category TEXT NOT NULL,
          threshold INTEGER NOT NULL CHECK (threshold IN (80, 100)),
          sent_at TEXT NOT NULL,
          UNIQUE(year, month, category, threshold)
        );
      `)
    },
  },
  {
    version: 4,
    name: '004_pending_actions_and_audit_logs',
    up(sqlite) {
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS pending_actions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          sender_number TEXT NOT NULL,
          action_type TEXT NOT NULL,
          transaction_id INTEGER,
          payload_json TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pending_actions_sender_type ON pending_actions(sender_number, action_type);
        CREATE INDEX IF NOT EXISTS idx_pending_actions_expires ON pending_actions(expires_at);
        CREATE TABLE IF NOT EXISTS transaction_audit_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          transaction_id INTEGER NOT NULL,
          action TEXT NOT NULL,
          old_data_json TEXT,
          new_data_json TEXT,
          changed_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY(transaction_id) REFERENCES transactions(id)
        );
        CREATE INDEX IF NOT EXISTS idx_audit_transaction ON transaction_audit_logs(transaction_id);
      `)
    },
  },
  {
    version: 5,
    name: '005_recurring_bills',
    up(sqlite) {
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS recurring_bills (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          estimated_amount INTEGER NOT NULL CHECK (estimated_amount > 0),
          due_day INTEGER NOT NULL CHECK (due_day BETWEEN 1 AND 31),
          category TEXT NOT NULL,
          account TEXT NOT NULL,
          is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          deleted_at TEXT
        );
        CREATE TABLE IF NOT EXISTS recurring_bill_payments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          recurring_bill_id INTEGER NOT NULL,
          year INTEGER NOT NULL,
          month INTEGER NOT NULL,
          transaction_id INTEGER NOT NULL,
          paid_at TEXT NOT NULL,
          UNIQUE(recurring_bill_id, year, month),
          FOREIGN KEY(recurring_bill_id) REFERENCES recurring_bills(id),
          FOREIGN KEY(transaction_id) REFERENCES transactions(id)
        );
        CREATE TABLE IF NOT EXISTS recurring_bill_reminder_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          recurring_bill_id INTEGER NOT NULL,
          year INTEGER NOT NULL,
          month INTEGER NOT NULL,
          recipient_number TEXT NOT NULL,
          sent_at TEXT NOT NULL,
          UNIQUE(recurring_bill_id, year, month, recipient_number),
          FOREIGN KEY(recurring_bill_id) REFERENCES recurring_bills(id)
        );
      `)
    },
  },
  {
    version: 6,
    name: '006_scheduled_reports',
    up(sqlite) {
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS scheduled_report_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          report_type TEXT NOT NULL,
          year INTEGER NOT NULL,
          month INTEGER NOT NULL,
          recipient_number TEXT NOT NULL,
          sent_at TEXT NOT NULL,
          status TEXT NOT NULL,
          UNIQUE(report_type, year, month, recipient_number)
        );
      `)
    },
  },
  {
    version: 7,
    name: '007_backup_metadata_if_needed',
    up(sqlite) {
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS backup_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          backup_type TEXT NOT NULL,
          filename TEXT NOT NULL,
          size_bytes INTEGER NOT NULL,
          status TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
      `)
    },
  },
]

/** Menjalankan migration berurutan; status dicatat hanya setelah migration sukses. */
export function runMigrations(sqlite, { backupDir, logger, now = new Date(), timezone = 'Asia/Jakarta', skipBackup = false } = {}) {
  const hasMigrationTable = tableExists(sqlite, 'schema_migrations')
  const applied = hasMigrationTable
    ? new Set(sqlite.prepare('SELECT version FROM schema_migrations').all().map((row) => row.version))
    : new Set()
  const pending = MIGRATIONS.filter((migration) => !applied.has(migration.version))
  if (pending.length === 0) return { applied: [], backup: null }

  let backup = null
  if (!skipBackup && tableExists(sqlite, 'transactions')) {
    if (!backupDir) throw new Error('BACKUP_DIR wajib tersedia sebelum migration database lama.')
    backup = createPreMigrationBackup(sqlite, backupDir, { now, timezone })
    logger?.info({ sizeBytes: backup.sizeBytes }, 'Backup pre-migration berhasil diverifikasi')
  }

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT UNIQUE NOT NULL,
      applied_at TEXT NOT NULL
    )
  `)
  const insertMigration = sqlite.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
  const appliedNow = []
  for (const migration of pending) {
    const apply = sqlite.transaction(() => {
      migration.up(sqlite)
      insertMigration.run(migration.version, migration.name, now.toISOString())
    })
    try {
      apply()
      appliedNow.push(migration.name)
      logger?.info({ migrationVersion: migration.version, migrationName: migration.name }, 'Migration database berhasil')
    } catch (error) {
      throw new Error(`Migration ${migration.name} gagal; perubahan dibatalkan. ${error.message}`, { cause: error })
    }
  }
  return { applied: appliedNow, backup }
}

export { MIGRATIONS }

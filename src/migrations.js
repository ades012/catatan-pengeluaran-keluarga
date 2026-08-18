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
export function createPreMigrationBackup(sqlite, backupDir, { now = new Date(), timezone = 'Asia/Jakarta', prefix = 'pre-migration' } = {}) {
  fs.mkdirSync(backupDir, { recursive: true })
  const base = `${prefix}-${timestampForFilename(now, timezone)}`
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
  {
    version: 8,
    name: '008_financial_accounts',
    up(sqlite) {
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS financial_accounts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          normalized_name TEXT NOT NULL,
          account_type TEXT NOT NULL CHECK (account_type IN ('cash','bank','ewallet','credit_card','other')),
          initial_balance INTEGER NOT NULL DEFAULT 0,
          current_balance INTEGER NOT NULL DEFAULT 0,
          currency TEXT NOT NULL DEFAULT 'IDR',
          balance_initialized INTEGER NOT NULL DEFAULT 0 CHECK (balance_initialized IN (0,1)),
          is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          deleted_at TEXT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_financial_accounts_normalized_active
          ON financial_accounts(normalized_name) WHERE deleted_at IS NULL;
      `)
      const values = sqlite.prepare(`SELECT account AS name FROM transactions WHERE account IS NOT NULL AND trim(account)<>'' AND lower(trim(account))<>'tidak ditentukan'
        UNION SELECT source_account FROM transactions WHERE source_account IS NOT NULL AND trim(source_account)<>''
        UNION SELECT destination_account FROM transactions WHERE destination_account IS NOT NULL AND trim(destination_account)<>''`).all()
      const insert = sqlite.prepare(`INSERT OR IGNORE INTO financial_accounts
        (name,normalized_name,account_type,initial_balance,current_balance,currency,balance_initialized,is_active,created_by,created_at,updated_at)
        VALUES (?,?,?,?,?,'IDR',0,1,'migration',?,?)`)
      const now = new Date().toISOString()
      for (const row of values) {
        const name = String(row.name).trim().replace(/\s+/g, ' ')
        const normalized = name.toLocaleLowerCase('id-ID')
        const type = /cash|tunai|dompet/iu.test(name) ? 'cash' : /gopay|dana|ovo|shopeepay/iu.test(name) ? 'ewallet' : /kartu kredit/iu.test(name) ? 'credit_card' : 'bank'
        insert.run(name, normalized, type, 0, 0, now, now)
      }
    },
  },
  {
    version: 9,
    name: '009_account_ledger',
    up(sqlite) {
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS account_ledger (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          account_id INTEGER NOT NULL,
          transaction_id INTEGER,
          entry_type TEXT NOT NULL CHECK (entry_type IN ('credit','debit','adjustment')),
          direction TEXT NOT NULL CHECK (direction IN ('credit','debit')),
          amount INTEGER NOT NULL CHECK (amount > 0),
          balance_after INTEGER,
          reference_type TEXT NOT NULL,
          reference_id INTEGER,
          description TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY(account_id) REFERENCES financial_accounts(id),
          FOREIGN KEY(transaction_id) REFERENCES transactions(id)
        );
        CREATE INDEX IF NOT EXISTS idx_account_ledger_account ON account_ledger(account_id,id);
        CREATE INDEX IF NOT EXISTS idx_account_ledger_transaction ON account_ledger(transaction_id);
        CREATE TABLE IF NOT EXISTS finance_audit_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          entity_type TEXT NOT NULL,
          entity_id INTEGER,
          action TEXT NOT NULL,
          old_data_json TEXT,
          new_data_json TEXT,
          changed_by TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_finance_audit_entity ON finance_audit_logs(entity_type,entity_id);
      `)
    },
  },
  {
    version: 10,
    name: '010_debts_and_receivables',
    up(sqlite) {
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS debts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          type TEXT NOT NULL CHECK (type IN ('debt','receivable')),
          person_name TEXT NOT NULL,
          description TEXT NOT NULL,
          original_amount INTEGER NOT NULL CHECK (original_amount > 0),
          remaining_amount INTEGER NOT NULL CHECK (remaining_amount >= 0),
          due_date TEXT,
          status TEXT NOT NULL CHECK (status IN ('active','paid','partial','cancelled')),
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          settled_at TEXT,
          deleted_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_debts_type_status ON debts(type,status);
        CREATE TABLE IF NOT EXISTS debt_payments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          debt_id INTEGER NOT NULL,
          amount INTEGER NOT NULL CHECK (amount > 0),
          account TEXT NOT NULL,
          transaction_id INTEGER,
          notes TEXT,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY(debt_id) REFERENCES debts(id),
          FOREIGN KEY(transaction_id) REFERENCES transactions(id)
        );
        CREATE INDEX IF NOT EXISTS idx_debt_payments_debt ON debt_payments(debt_id,id);
      `)
    },
  },
  {
    version: 11,
    name: '011_financial_goals',
    up(sqlite) {
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS financial_goals (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          target_amount INTEGER NOT NULL CHECK (target_amount > 0),
          current_amount INTEGER NOT NULL DEFAULT 0 CHECK (current_amount >= 0),
          target_date TEXT,
          linked_account_id INTEGER,
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','cancelled')),
          completion_notified INTEGER NOT NULL DEFAULT 0 CHECK (completion_notified IN (0,1)),
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          completed_at TEXT,
          deleted_at TEXT,
          FOREIGN KEY(linked_account_id) REFERENCES financial_accounts(id)
        );
        CREATE INDEX IF NOT EXISTS idx_goals_status ON financial_goals(status);
        CREATE TABLE IF NOT EXISTS goal_contributions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          goal_id INTEGER NOT NULL,
          amount INTEGER NOT NULL CHECK (amount > 0),
          source_account TEXT,
          transaction_id INTEGER,
          notes TEXT,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY(goal_id) REFERENCES financial_goals(id),
          FOREIGN KEY(transaction_id) REFERENCES transactions(id)
        );
      `)
    },
  },
  {
    version: 12,
    name: '012_family_budget',
    up(sqlite) {
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS monthly_family_budgets (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          year INTEGER NOT NULL,
          month INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
          amount INTEGER NOT NULL CHECK (amount > 0),
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(year,month)
        );
      `)
    },
  },
  {
    version: 13,
    name: '013_weekly_reports',
    up(sqlite) {
      sqlite.exec(`
        CREATE INDEX IF NOT EXISTS idx_scheduled_reports_period ON scheduled_report_logs(report_type,year,month,recipient_number,status);
      `)
    },
  },
  {
    version: 14,
    name: '014_search_sessions',
    up(sqlite) {
      sqlite.exec(`
        CREATE INDEX IF NOT EXISTS idx_transactions_search_account ON transactions(account,transaction_date);
        CREATE INDEX IF NOT EXISTS idx_transactions_description ON transactions(description);
      `)
    },
  },
  {
    version: 15,
    name: '015_multimodal_sources_and_inbox',
    up(sqlite) {
      for (const [name, definition] of [
        ['quality_level', "TEXT CHECK (quality_level IS NULL OR quality_level IN ('high','medium','low'))"],
        ['merchant', 'TEXT'],
      ]) {
        if (!columnExists(sqlite, 'transactions', name)) sqlite.exec(`ALTER TABLE transactions ADD COLUMN ${name} ${definition}`)
      }
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS transaction_sources (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          transaction_id INTEGER NOT NULL,
          source_type TEXT NOT NULL CHECK (source_type IN ('manual','receipt','screenshot','voice','bank_notification','recurring','subscription','csv_import','system')),
          source_message_id TEXT,
          source_hash TEXT,
          media_type TEXT,
          original_filename TEXT,
          external_reference TEXT,
          parser_version TEXT NOT NULL,
          confidence TEXT CHECK (confidence IS NULL OR confidence IN ('high','medium','low')),
          created_at TEXT NOT NULL,
          FOREIGN KEY(transaction_id) REFERENCES transactions(id)
        );
        CREATE TABLE IF NOT EXISTS transaction_inbox (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          sender_number TEXT NOT NULL,
          source_type TEXT NOT NULL,
          source_message_id TEXT,
          extracted_data_json TEXT NOT NULL,
          source_hash TEXT,
          media_type TEXT,
          archive_relative_path TEXT,
          status TEXT NOT NULL CHECK (status IN ('pending','confirmed','cancelled','duplicate','expired')),
          expires_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS transaction_attachments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          transaction_id INTEGER NOT NULL,
          file_id TEXT NOT NULL,
          media_type TEXT NOT NULL,
          relative_path TEXT NOT NULL,
          sha256 TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY(transaction_id) REFERENCES transactions(id)
        );
        CREATE INDEX IF NOT EXISTS idx_transaction_sources_transaction ON transaction_sources(transaction_id);
        CREATE INDEX IF NOT EXISTS idx_transaction_sources_message ON transaction_sources(source_message_id);
        CREATE INDEX IF NOT EXISTS idx_transaction_sources_hash ON transaction_sources(source_hash);
        CREATE INDEX IF NOT EXISTS idx_transaction_sources_duplicate ON transaction_sources(source_hash,external_reference,source_message_id);
        CREATE INDEX IF NOT EXISTS idx_transaction_inbox_status ON transaction_inbox(status,created_at);
        CREATE INDEX IF NOT EXISTS idx_transaction_inbox_sender ON transaction_inbox(sender_number,status);
        CREATE INDEX IF NOT EXISTS idx_transaction_attachments_transaction ON transaction_attachments(transaction_id);
        CREATE INDEX IF NOT EXISTS idx_transaction_attachments_sha256 ON transaction_attachments(sha256);
        CREATE INDEX IF NOT EXISTS idx_transactions_merchant_date ON transactions(merchant,transaction_date);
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
    const prefix = pending.some((migration) => migration.version >= 15)
      ? 'pre-v5-migration'
      : pending.some((migration) => migration.version >= 8) ? 'pre-v3-migration' : 'pre-migration'
    backup = createPreMigrationBackup(sqlite, backupDir, { now, timezone, prefix })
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

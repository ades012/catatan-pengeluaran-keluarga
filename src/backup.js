import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { jakartaParts } from './formatter.js'

function backupFilename(date, timezone) {
  const p = jakartaParts(date, timezone)
  return `expenses-${p.year}-${p.month}-${p.day}-${p.hour}${p.minute}${p.second}.db`
}

/** Backup online better-sqlite3, verifikasi integrity, lalu catat metadata. */
export async function createVerifiedBackup({ db, backupDir, now = new Date(), timezone = 'Asia/Jakarta', type = 'manual' }) {
  fs.mkdirSync(backupDir, { recursive: true })
  const base = backupFilename(now, timezone); let destination = path.join(backupDir, base); let suffix = 1
  while (fs.existsSync(destination)) destination = path.join(backupDir, base.replace(/\.db$/u, `-${suffix++}.db`))
  await db.backupTo(destination)
  const check = new Database(destination, { readonly: true, fileMustExist: true })
  try {
    const integrity = check.pragma('integrity_check', { simple: true })
    if (integrity !== 'ok' || check.prepare('SELECT 1 AS ok').get().ok !== 1) throw new Error(`Verifikasi backup gagal: ${integrity}`)
  } finally { check.close() }
  const sizeBytes = fs.statSync(destination).size
  db.recordBackup({ backupType: type, filename: destination, sizeBytes, status: 'verified', createdAt: now.toISOString() })
  return { destination, sizeBytes }
}

export function cleanupOldBackups(backupDir, retentionDays, now = Date.now()) {
  if (!fs.existsSync(backupDir)) return 0
  const cutoff = now - retentionDays * 86_400_000
  let removed = 0
  for (const entry of fs.readdirSync(backupDir, { withFileTypes: true })) {
    if (!entry.isFile() || !/^expenses-.*\.db$/u.test(entry.name)) continue
    const filename = path.join(backupDir, entry.name)
    if (fs.statSync(filename).mtimeMs < cutoff) { fs.unlinkSync(filename); removed += 1 }
  }
  return removed
}

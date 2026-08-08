import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

const HEADERS = ['id', 'jenis', 'tanggal_transaksi', 'waktu_dicatat', 'keterangan', 'kategori', 'nominal', 'akun', 'akun_asal', 'akun_tujuan', 'pencatat', 'nomor_pencatat', 'status']

function escapeCsv(value) {
  const text = String(value ?? '')
  return /[",\r\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

/** Membentuk CSV UTF-8 BOM yang aman dibuka Excel. */
export function createCsv(rows) {
  const lines = [HEADERS, ...rows.map((row) => [
    row.id, row.transaction_type, row.transaction_date, row.created_at, row.description, row.category,
    row.amount, row.account, row.source_account, row.destination_account, row.sender_name,
    row.sender_number, row.deleted_at ? 'dihapus' : 'aktif',
  ])]
  return `\uFEFF${lines.map((line) => line.map(escapeCsv).join(',')).join('\r\n')}\r\n`
}

export function writeCsvExport(exportDir, filename, rows) {
  fs.mkdirSync(exportDir, { recursive: true })
  const safeName = path.basename(filename)
  const destination = path.join(exportDir, `${randomUUID()}-${safeName}`)
  fs.writeFileSync(destination, createCsv(rows), { encoding: 'utf8', flag: 'wx' })
  return destination
}

export function cleanupExports(exportDir, now = Date.now(), maxAgeMs = 3_600_000) {
  if (!fs.existsSync(exportDir)) return 0
  let removed = 0
  for (const entry of fs.readdirSync(exportDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.csv')) continue
    const filename = path.join(exportDir, entry.name)
    if (now - fs.statSync(filename).mtimeMs >= maxAgeMs) { fs.unlinkSync(filename); removed += 1 }
  }
  return removed
}

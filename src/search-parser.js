import { currentMonth, getMonthRange, parseIndonesianMonth } from './formatter.js'
import { parseExpense } from './expense-parser.js'

function amount(value, maxAmount) {
  const parsed = parseExpense(`nilai ${value}`, { maxAmount })
  return parsed.ok ? parsed.amount : null
}

/** Parser filter pencarian deterministik; SQL dibangun repository dari whitelist. */
export function parseSearch(text, { now = new Date(), timezone = 'Asia/Jakarta', maxAmount = 1_000_000_000 } = {}) {
  let value = String(text).trim().replace(/\s+/g, ' '); const filters = {}
  if (value.length > 100) return { ok: false, message: 'Pencarian terlalu panjang. Maksimal 100 karakter.' }
  const range = value.match(/\b(\d[\d.,]*(?:\s*(?:k|rb|ribu|jt|juta))?)\s*-\s*(\d[\d.,]*(?:\s*(?:k|rb|ribu|jt|juta))?)\b/iu)
  const comparison = !range && value.match(/(?:^|\s)(>=|>|<=|<)\s*(\d[\d.,]*(?:\s*(?:k|rb|ribu|jt|juta))?)/iu)
  if (range) { filters.minAmount = amount(range[1], maxAmount); filters.maxAmount = amount(range[2], maxAmount); value = value.replace(range[0], ' ') }
  if (comparison) {
    const parsed = amount(comparison[2], maxAmount); if (!parsed) return { ok: false, message: 'Filter nominal tidak valid.' }
    if (comparison[1].startsWith('>')) { filters.minAmount = parsed; filters.minInclusive = comparison[1] === '>=' } else { filters.maxAmount = parsed; filters.maxInclusive = comparison[1] === '<=' }
    value = value.replace(comparison[0], ' ')
  }
  const account = value.match(/\bvia\s+([\p{L}\d ]+?)(?=\s+(?:bulan|kategori|oleh)|$)/iu); if (account) { filters.account = account[1].trim(); value = value.replace(account[0], ' ') }
  const category = value.match(/\bkategori\s+([\p{L}& -]+?)(?=\s+(?:bulan|oleh|via)|$)/iu); if (category) { filters.category = category[1].trim(); value = value.replace(category[0], ' ') }
  const sender = value.match(/\boleh\s+([\p{L} ]+?)(?=\s+(?:bulan|kategori|via)|$)/iu); if (sender) { filters.senderName = sender[1].trim(); value = value.replace(sender[0], ' ') }
  const thisMonth = value.match(/\bbulan ini\b/iu)
  const namedMonth = !thisMonth && value.match(new RegExp(`\\b(januari|februari|maret|april|mei|juni|juli|agustus|september|oktober|november|desember)(?:\\s+(\\d{4}))?\\b`, 'iu'))
  if (thisMonth || namedMonth) {
    const current = currentMonth(now, timezone); const month = thisMonth ? current.month : parseIndonesianMonth(namedMonth[1]); const year = namedMonth?.[2] ? Number(namedMonth[2]) : current.year
    Object.assign(filters, getMonthRange(year, month)); value = value.replace((thisMonth ?? namedMonth)[0], ' ')
  }
  value = value.replace(/^transaksi\b/iu, ' ').replace(/\s+/g, ' ').trim()
  if (value) filters.term = value
  if (!filters.term && !filters.category && !filters.account && !filters.senderName && filters.minAmount == null && filters.maxAmount == null && !filters.start) return { ok: false, message: 'Masukkan kata atau filter pencarian.' }
  return { ok: true, filters, label: String(text).trim() }
}

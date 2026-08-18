import { categorizeExpense } from './categorizer.js'

/** Mengurai statement teks sederhana baris-per-baris. */
export function parseStatementText(text, { year = new Date().getFullYear(), maxAmount = 1_000_000_000 } = {}) {
  const rows = []
  for (const line of String(text ?? '').split(/\r?\n/u).map((item) => item.trim()).filter(Boolean)) {
    const match = line.match(/^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?\s+(.+?)\s+([+-])\s?(?:rp\s*)?(\d[\d.]*)$/iu)
    if (!match) continue
    const rowYear = match[3] ? (match[3].length === 2 ? 2000 + Number(match[3]) : Number(match[3])) : year
    const amount = Number(match[6].replaceAll('.', ''))
    const date = new Date(Date.UTC(rowYear, Number(match[2]) - 1, Number(match[1])))
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > maxAmount || date.getUTCDate() !== Number(match[1])) continue
    const description = match[4].trim(); const transactionType = match[5] === '-' ? 'expense' : 'income'
    rows.push({ description, amount, transactionType, category: transactionType === 'expense' ? categorizeExpense(description) : 'Pemasukan Lainnya', transactionDate: `${date.toISOString().slice(0, 10)}T12:00:00+07:00` })
  }
  return rows
}


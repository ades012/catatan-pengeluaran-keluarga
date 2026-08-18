import { parseExpense } from './expense-parser.js'
import { categorizeExpense } from './categorizer.js'
import { categorizeIncome } from './income-categorizer.js'
import { normalizeAccount } from './accounts.js'

const AMOUNT = /(?:rp\s*)?\d[\d.,]*(?:\s*(?:k|rb|ribu|jt|juta))?/iu

function parseDate(text) {
  const match = text.match(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})(?:\s+(\d{1,2}):(\d{2}))?/u)
  if (!match) return null
  const year = match[3].length === 2 ? 2000 + Number(match[3]) : Number(match[3])
  return `${year}-${String(Number(match[2])).padStart(2, '0')}-${String(Number(match[1])).padStart(2, '0')}T${String(Number(match[4] ?? 12)).padStart(2, '0')}:${match[5] ?? '00'}:00+07:00`
}

/** Parser generik notifikasi bank/e-wallet, tanpa regex dari input pengguna. */
export function parseFinancialNotification(text, { maxAmount = 1_000_000_000 } = {}) {
  const raw = String(text ?? '').trim(); const lower = raw.toLocaleLowerCase('id-ID')
  const debit = /\b(?:debit|pembayaran|purchase|transaksi keluar|payment|bayar)\b/iu.test(lower)
  const credit = /\b(?:kredit|uang masuk|incoming|dana masuk|received)\b/iu.test(lower)
  const transfer = /\b(?:transfer|kirim|penerima|tujuan)\b/iu.test(lower)
  const amountToken = raw.match(AMOUNT)?.[0]
  const parsed = amountToken ? parseExpense(`nilai ${amountToken}`, { maxAmount }) : null
  const reference = raw.match(/(?:nomor\s*referensi|no\.?\s*ref|reference|ref)\s*[:#-]?\s*([a-z0-9-]{4,40})/iu)?.[1] ?? null
  const merchant = raw.match(/(?:merchant|di|ke|tujuan|penerima)\s+([\p{L}\d .&'-]{2,50}?)(?=\s+(?:menggunakan|tanggal|rekening|pada|\d{1,2}[/-])|$)/iu)?.[1]?.trim() ?? null
  const accountKey = ['gopay', 'dana', 'ovo', 'shopeepay', 'linkaja'].find((name) => lower.includes(name)) ?? null
  const account = accountKey ? normalizeAccount(accountKey) ?? accountKey : null
  let transactionType = transfer ? 'transfer' : debit && !credit ? 'expense' : credit && !debit ? 'income' : null
  if (debit && credit) transactionType = null
  const notificationContext = /\b(?:transaksi|berhasil|merchant|rekening|qris|qr payment|saldo|referensi|dana masuk|uang masuk|incoming|received|gopay|dana|ovo|shopeepay|linkaja)\b/iu.test(lower) || /\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/u.test(lower)
  return { detected: Boolean((debit || credit || transfer || /qris|qr payment/iu.test(lower)) && notificationContext), transactionType,
    amount: parsed?.ok ? parsed.amount : null, merchant, description: merchant || (transactionType === 'income' ? 'Dana masuk' : transactionType === 'transfer' ? 'Transfer' : 'Transaksi'),
    category: transactionType === 'expense' ? categorizeExpense(merchant || raw) : transactionType === 'income' ? categorizeIncome(merchant || raw) : 'Transfer',
    account, reference, date: parseDate(raw), qualityLevel: parsed?.ok && transactionType && (merchant || reference) ? 'high' : parsed?.ok && transactionType ? 'medium' : 'low',
    ambiguous: !parsed?.ok || !transactionType }
}

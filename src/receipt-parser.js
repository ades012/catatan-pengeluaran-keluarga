import { categorizeExpense } from './categorizer.js'

const MONEY = /(?:rp\s*)?(\d{1,3}(?:[.]\d{3})+|\d+)(?:[.,](\d{2}))?/giu
const FINAL_TOTAL = /\b(?:grand\s*total|total\s*bayar|total\s*payment|jumlah\s*bayar|amount\s*due|total)\b/iu
const EXCLUDED = /\b(?:subtotal|sub\s*total|kembalian|change|cash|tunai|diskon|discount|pajak|ppn)\b/iu

function moneyValues(line) {
  return [...line.matchAll(MONEY)].map((match) => Number(match[1].replaceAll('.', ''))).filter(Number.isSafeInteger)
}

function receiptDate(text) {
  const numeric = text.match(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})\b/u)
  if (numeric) {
    const year = numeric[3].length === 2 ? 2000 + Number(numeric[3]) : Number(numeric[3])
    const value = new Date(Date.UTC(year, Number(numeric[2]) - 1, Number(numeric[1])))
    if (value.getUTCDate() === Number(numeric[1]) && value.getUTCMonth() === Number(numeric[2]) - 1) return value.toISOString().slice(0, 10)
  }
  const names = 'januari februari maret april mei juni juli agustus september oktober november desember'.split(' ')
  const named = text.match(new RegExp(`\\b(\\d{1,2})\\s+(${names.join('|')})\\s+(\\d{4})\\b`, 'iu'))
  if (named) return `${named[3]}-${String(names.indexOf(named[2].toLocaleLowerCase('id-ID')) + 1).padStart(2, '0')}-${String(Number(named[1])).padStart(2, '0')}`
  return null
}

function detectMerchant(lines) {
  return lines.find((line) => /\p{L}/u.test(line) && line.length >= 3 && line.length <= 60 &&
    !/\b(?:struk|receipt|kasir|cashier|tanggal|date|telp|total|subtotal|qty|alamat|terima kasih)\b/iu.test(line))?.trim() ?? null
}

/** Parser struk deterministik. Tidak pernah menyimpan transaksi. */
export function parseReceipt(text) {
  const lines = String(text ?? '').split(/\r?\n/u).map((line) => line.trim()).filter(Boolean)
  const candidates = []
  for (const [index, line] of lines.entries()) {
    if (!FINAL_TOTAL.test(line) || EXCLUDED.test(line)) continue
    for (const amount of moneyValues(line)) if (amount > 0) candidates.push({ amount, line: index, score: /grand|bayar|payment|amount due/iu.test(line) ? 3 : 2 })
    if (!moneyValues(line).length && lines[index + 1]) for (const amount of moneyValues(lines[index + 1])) candidates.push({ amount, line: index + 1, score: 1 })
  }
  const highest = Math.max(0, ...candidates.map((item) => item.score))
  const totals = [...new Set(candidates.filter((item) => item.score === highest).map((item) => item.amount))]
  const merchant = detectMerchant(lines)
  const date = receiptDate(text)
  const items = lines.flatMap((line) => {
    if (FINAL_TOTAL.test(line) || EXCLUDED.test(line)) return []
    const values = moneyValues(line); const label = line.replace(MONEY, '').replace(/\s+/g, ' ').trim()
    return values.length === 1 && /\p{L}/u.test(label) ? [{ description: label, amount: values[0] }] : []
  }).slice(0, 30)
  const qualityLevel = totals.length === 1 && merchant && date ? 'high' : totals.length === 1 ? 'medium' : 'low'
  return { kind: 'receipt', merchant, date, total: totals.length === 1 ? totals[0] : null, totalCandidates: totals, items,
    category: merchant ? categorizeExpense(merchant) : 'Lain-lain', qualityLevel, needsReview: totals.length !== 1 }
}

/** Klasifikasi gambar berbasis indikator OCR tanpa model ML. */
export function classifyImageText(text) {
  const value = String(text ?? '').toLocaleLowerCase('id-ID')
  const receipt = ['total', 'subtotal', 'cashier', 'change', 'qty', 'item', 'ppn', 'kembalian'].filter((word) => value.includes(word)).length
  const financial = ['transfer berhasil', 'transaksi berhasil', 'debit', 'kredit', 'rekening', 'qris', 'saldo', 'penerima', 'nomor referensi'].filter((word) => value.includes(word)).length
  if (receipt >= 2 && receipt > financial) return 'receipt'
  if (financial >= 2 && financial > receipt) return 'screenshot'
  return 'unknown'
}


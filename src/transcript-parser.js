import { parseExpense } from './expense-parser.js'
import { categorizeExpense } from './categorizer.js'
import { categorizeIncome } from './income-categorizer.js'
import { normalizeAccount } from './accounts.js'

const ONES = new Map([['nol', 0], ['satu', 1], ['dua', 2], ['tiga', 3], ['empat', 4], ['lima', 5], ['enam', 6], ['tujuh', 7], ['delapan', 8], ['sembilan', 9]])

function wordsToNumber(words) {
  let total = 0; let current = 0; let used = false
  for (const word of words) {
    if (ONES.has(word)) { current += ONES.get(word); used = true } else if (word === 'sepuluh') { current += 10; used = true } else if (word === 'sebelas') { current += 11; used = true }
    else if (word === 'belas' && current > 0) current += 10
    else if (word === 'puluh' && current > 0) current *= 10
    else if (word === 'ratus' && current > 0) current *= 100
    else if (word === 'ribu') { total += Math.max(1, current) * 1000; current = 0; used = true }
    else if (word === 'juta') { total += Math.max(1, current) * 1_000_000; current = 0; used = true }
    else break
  }
  return used ? total + current : null
}

/** Mengubah transcript Bahasa Indonesia menjadi kandidat transaksi, tanpa auto-save. */
export function parseTranscript(text, { maxAmount = 1_000_000_000 } = {}) {
  let value = String(text ?? '').trim().replace(/[.,!?]/g, ' ').replace(/\s+/g, ' ')
  const tokens = value.toLocaleLowerCase('id-ID').split(' ')
  let amount = null; let start = -1; let end = -1
  for (let index = 0; index < tokens.length; index += 1) {
    const candidate = wordsToNumber(tokens.slice(index))
    if (candidate && candidate <= maxAmount) { amount = candidate; start = index; end = index; while (end + 1 < tokens.length && /^(?:nol|satu|dua|tiga|empat|lima|enam|tujuh|delapan|sembilan|sepuluh|sebelas|belas|puluh|ratus|ribu|juta)$/u.test(tokens[end + 1])) end += 1; break }
  }
  if (!amount) {
    const parsed = parseExpense(value, { maxAmount }); if (parsed.ok) { amount = parsed.amount; value = parsed.description }
  } else value = tokens.filter((_, index) => index < start || index > end).join(' ')
  const accountMatch = value.match(/\b(?:pakai|via|dari)\s+([\p{L}\d ]+)$/iu); const rawAccount = accountMatch?.[1]?.trim() ?? null
  const account = rawAccount ? normalizeAccount(rawAccount) ?? rawAccount : null
  if (accountMatch) value = value.slice(0, accountMatch.index).trim()
  value = value.replace(/^(?:tadi|saya|aku)\s+/iu, '').trim()
  const transactionType = /\b(?:pemasukan|gaji|bonus|terima|uang masuk)\b/iu.test(value) ? 'income' : 'expense'
  value = value.replace(/^pemasukan\s+/iu, '').trim()
  return { ok: Boolean(amount && /\p{L}/u.test(value)), amount, description: value, account,
    transactionType, category: transactionType === 'expense' ? categorizeExpense(value) : categorizeIncome(value), qualityLevel: amount && value ? 'medium' : 'low' }
}

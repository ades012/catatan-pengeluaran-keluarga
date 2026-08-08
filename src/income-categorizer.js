import { normalizeWords } from './categorizer.js'

export const INCOME_RULES = [
  { category: 'Gaji', keywords: ['gaji', 'upah', 'uang lembur', 'lembur'] },
  { category: 'Bonus', keywords: ['bonus', 'insentif', 'thr'] },
  { category: 'Usaha', keywords: ['usaha', 'jualan', 'bisnis', 'fee', 'komisi'] },
  { category: 'Penjualan', keywords: ['jual barang', 'penjualan', 'jual'] },
  { category: 'Hadiah', keywords: ['hadiah', 'kado'] },
  { category: 'Pengembalian Dana', keywords: ['pengembalian dana', 'refund', 'cashback'] },
]

export function categorizeIncome(description) {
  const normalized = ` ${normalizeWords(description)} `
  const matches = INCOME_RULES.flatMap((rule, ruleIndex) => rule.keywords
    .filter((keyword) => normalized.includes(` ${normalizeWords(keyword)} `))
    .map((keyword) => ({ category: rule.category, length: normalizeWords(keyword).length, ruleIndex })))
  matches.sort((a, b) => b.length - a.length || a.ruleIndex - b.ruleIndex)
  return matches[0]?.category ?? 'Pemasukan Lainnya'
}

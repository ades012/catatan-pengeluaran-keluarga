import { CATEGORY_RULES } from './category-rules.js'

export const EXPENSE_CATEGORIES = [...CATEGORY_RULES.map((item) => item.category), 'Lain-lain']

const ALIASES = new Map([
  ['makanan', 'Makanan & Minuman'], ['makanan & minuman', 'Makanan & Minuman'],
  ['rumah tangga', 'Kebutuhan Rumah Tangga'], ['kebutuhan rumah tangga', 'Kebutuhan Rumah Tangga'],
  ['transport', 'Transportasi'], ['transportasi', 'Transportasi'], ['tagihan', 'Tagihan'],
  ['anak', 'Anak'], ['kesehatan', 'Kesehatan'], ['pendidikan', 'Pendidikan'],
  ['hiburan', 'Hiburan'], ['belanja pribadi', 'Belanja Pribadi'],
  ['cicilan', 'Cicilan & Utang'], ['cicilan & utang', 'Cicilan & Utang'],
  ['sosial', 'Sosial & Sedekah'], ['sosial & sedekah', 'Sosial & Sedekah'],
  ['lain-lain', 'Lain-lain'], ['lain lain', 'Lain-lain'],
])

export function normalizeExpenseCategory(value) {
  return ALIASES.get(String(value ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('id-ID')) ?? null
}

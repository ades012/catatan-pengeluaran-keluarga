import { CATEGORY_RULES } from './category-rules.js'

export function normalizeWords(text) {
  return String(text ?? '')
    .toLocaleLowerCase('id-ID')
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
}

function containsPhrase(normalizedText, phrase) {
  return ` ${normalizedText} `.includes(` ${normalizeWords(phrase)} `)
}

/** Menentukan kategori deterministik berdasarkan kata/frasa utuh. */
export function categorizeExpense(description, rules = CATEGORY_RULES) {
  const normalized = normalizeWords(description)
  const matches = rules.flatMap((rule, ruleIndex) => rule.keywords
    .filter((keyword) => containsPhrase(normalized, keyword))
    .map((keyword) => ({ category: rule.category, length: normalizeWords(keyword).length, ruleIndex })))
  matches.sort((a, b) => b.length - a.length || a.ruleIndex - b.ruleIndex)
  return matches[0]?.category ?? 'Lain-lain'
}

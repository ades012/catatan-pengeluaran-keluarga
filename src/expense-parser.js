const COMMAND_PATTERN = /^(?:bantuan|ping|riwayat(?:\s+saya)?|hapus\s+terakhir|konfirmasi\s+hapus\s+\d+|rekap\s+(?:hari\s+ini|bulan\s+ini|[a-z]+\s+\d{4}))$/iu
const MONTH_NAMES = 'januari februari maret april mei juni juli agustus september oktober november desember'
const DATE_PATTERNS = [
  /\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/gu,
  new RegExp(`\\b\\d{1,2}\\s+(?:${MONTH_NAMES.replaceAll(' ', '|')})\\s+\\d{4}\\b`, 'giu'),
  /\b(?:19|20)\d{2}[01]\d[0-3]\d\b/gu,
]
const AMOUNT_PATTERN = /(?<![\p{L}\p{N}])(?:rp\s*)?[+-]?\d+(?:[.,]\d+)*(?:\s*(?:ribu|rb|k|juta|jt))?(?![\p{L}\p{N}])/giu

export function isCommandText(text) {
  return COMMAND_PATTERN.test(String(text ?? '').trim().replace(/\s+/g, ' '))
}

function isInsideSpan(start, end, spans) {
  return spans.some((span) => start < span.end && end > span.start)
}

function findIgnoredSpans(text) {
  const spans = []
  for (const pattern of DATE_PATTERNS) {
    pattern.lastIndex = 0
    for (const match of text.matchAll(pattern)) spans.push({ start: match.index, end: match.index + match[0].length })
  }
  const phonePattern = /(?<!\d)(?:\+?62|0)8\d{7,12}(?!\d)/gu
  for (const match of text.matchAll(phonePattern)) spans.push({ start: match.index, end: match.index + match[0].length })
  return spans
}

function parseDigitsWithUnit(numberText, unit) {
  const multiplier = ['k', 'rb', 'ribu'].includes(unit) ? 1_000 : 1_000_000
  if (/^\d{1,3}(?:[.,]\d{3})+$/u.test(numberText)) {
    return Number(numberText.replace(/[.,]/g, '')) * multiplier
  }
  const separator = numberText.match(/[.,]/)?.[0]
  if (!separator) return Number(numberText) * multiplier
  const [whole, fraction] = numberText.split(separator)
  if (fraction.length === 3) return Number(`${whole}${fraction}`) * multiplier
  if (fraction.length > 2) return null
  return (Number(whole) * multiplier) + ((Number(fraction) * multiplier) / (10 ** fraction.length))
}

function parseCandidate(raw) {
  const cleaned = raw.toLocaleLowerCase('id-ID').replace(/^rp\s*/u, '').replace(/\s+/g, '')
  const unitMatch = cleaned.match(/(ribu|juta|rb|jt|k)$/u)
  const unit = unitMatch?.[1]
  const numberText = unit ? cleaned.slice(0, -unit.length) : cleaned

  if (/^[+-]/u.test(numberText)) {
    const signed = Number(numberText.replace(/[.,]/g, ''))
    return { kind: 'invalid', amount: signed }
  }
  if (unit) {
    const amount = parseDigitsWithUnit(numberText, unit)
    return Number.isSafeInteger(amount) ? { kind: 'amount', amount } : { kind: 'invalid' }
  }
  if (/^\d+$/u.test(numberText)) return { kind: 'amount', amount: Number(numberText) }
  if (/^\d{1,3}(?:[.,]\d{3})+$/u.test(numberText)) {
    return { kind: 'amount', amount: Number(numberText.replace(/[.,]/g, '')) }
  }
  return { kind: 'invalid' }
}

function cleanDescription(text) {
  return text
    .replace(/\s+/g, ' ')
    .replace(/^[\s,;:.-]+|[\s,;:.-]+$/g, '')
    .trim()
}

/**
 * Memisahkan satu nominal Rupiah dan keterangannya tanpa floating point.
 * @returns {{ok: true, amount: number, description: string}|{ok: false, code: string, message: string}}
 */
export function parseExpense(text, { maxAmount = 1_000_000_000 } = {}) {
  const input = String(text ?? '').trim()
  if (!input) return { ok: false, code: 'EMPTY', message: 'Pesan kosong. Kirim keterangan dan nominal pengeluaran.' }
  if (isCommandText(input)) return { ok: false, code: 'COMMAND', message: 'Pesan ini adalah perintah, bukan transaksi.' }

  const ignoredSpans = findIgnoredSpans(input)
  const candidates = []
  AMOUNT_PATTERN.lastIndex = 0
  for (const match of input.matchAll(AMOUNT_PATTERN)) {
    const start = match.index
    const end = start + match[0].length
    if (isInsideSpan(start, end, ignoredSpans)) continue
    candidates.push({ raw: match[0], start, end, parsed: parseCandidate(match[0]) })
  }

  if (candidates.length === 0) {
    return { ok: false, code: 'NO_AMOUNT', message: 'Nominal tidak ditemukan. Contoh: makan siang 25rb.' }
  }
  if (candidates.length > 1) {
    return { ok: false, code: 'AMBIGUOUS', message: 'Ditemukan lebih dari satu nominal. Kirim satu pengeluaran per pesan, ya.' }
  }

  const candidate = candidates[0]
  if (candidate.parsed.kind !== 'amount' || !Number.isSafeInteger(candidate.parsed.amount) || candidate.parsed.amount <= 0) {
    return { ok: false, code: 'INVALID_AMOUNT', message: 'Nominal harus berupa Rupiah yang lebih besar dari nol.' }
  }
  if (candidate.parsed.amount > maxAmount) {
    return { ok: false, code: 'TOO_LARGE', message: `Nominal melebihi batas maksimal Rp${new Intl.NumberFormat('id-ID').format(maxAmount)}.` }
  }

  const description = cleanDescription(`${input.slice(0, candidate.start)} ${input.slice(candidate.end)}`)
  if (description.length < 2 || !/\p{L}{2,}/u.test(description)) {
    return { ok: false, code: 'NO_DESCRIPTION', message: 'Keterangan pengeluaran belum jelas. Contoh: makan siang 25rb.' }
  }
  return { ok: true, amount: candidate.parsed.amount, description }
}

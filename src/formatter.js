const CURRENCY = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 })
const MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember']

export function formatRupiah(amount) {
  return CURRENCY.format(amount).replace(/\s/g, '')
}

export function jakartaParts(date = new Date(), timezone = 'Asia/Jakarta') {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date)
  return Object.fromEntries(parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]))
}

export function toJakartaIso(date = new Date(), timezone = 'Asia/Jakarta') {
  const p = jakartaParts(date, timezone)
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}+07:00`
}

export function getDayRange(date = new Date(), timezone = 'Asia/Jakarta') {
  const p = jakartaParts(date, timezone)
  const day = `${p.year}-${p.month}-${p.day}`
  const next = new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day) + 1))
  const nextDay = `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`
  return { start: `${day}T00:00:00+07:00`, end: `${nextDay}T00:00:00+07:00` }
}

export function getMonthRange(year, month) {
  const start = `${year}-${String(month).padStart(2, '0')}-01T00:00:00+07:00`
  const nextYear = month === 12 ? year + 1 : year
  const nextMonth = month === 12 ? 1 : month + 1
  const end = `${nextYear}-${String(nextMonth).padStart(2, '0')}-01T00:00:00+07:00`
  return { start, end }
}

export function currentMonth(date = new Date(), timezone = 'Asia/Jakarta') {
  const p = jakartaParts(date, timezone)
  return { year: Number(p.year), month: Number(p.month) }
}

export function formatDateTime(iso, timezone = 'Asia/Jakarta') {
  const p = jakartaParts(new Date(iso), timezone)
  return `${Number(p.day)} ${monthName(Number(p.month))} ${p.year}, ${p.hour}.${p.minute} WIB`
}

export function monthName(month) {
  return MONTHS[month - 1]
}

export function parseIndonesianMonth(name) {
  const index = MONTHS.findIndex((month) => month.toLocaleLowerCase('id-ID') === String(name).toLocaleLowerCase('id-ID'))
  return index < 0 ? null : index + 1
}

export function capitalizeDescription(value) {
  const text = String(value).trim()
  return text ? text[0].toLocaleUpperCase('id-ID') + text.slice(1) : text
}

export function formatDate(iso, timezone = 'Asia/Jakarta') {
  const p = jakartaParts(new Date(iso), timezone)
  return `${Number(p.day)} ${monthName(Number(p.month))} ${p.year}`
}

export function formatPercentage(value) {
  if (!Number.isFinite(value)) return 'tidak dapat dihitung'
  return `${value.toFixed(1).replace('.', ',')}%`
}

export function previousMonth(year, month) {
  return month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 }
}

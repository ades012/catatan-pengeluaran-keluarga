import { jakartaParts, parseIndonesianMonth, toJakartaIso } from './formatter.js'

function jakartaNoon(year, month, day) {
  return new Date(`${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T12:00:00+07:00`)
}

/** Memisahkan ekspresi tanggal Indonesia dari teks transaksi. */
export function parseTransactionDate(text, { now = new Date(), timezone = 'Asia/Jakarta', limitDays = 90 } = {}) {
  const source = String(text).trim()
  const parts = jakartaParts(now, timezone)
  const today = jakartaNoon(Number(parts.year), Number(parts.month), Number(parts.day))
  let selected = today
  let cleaned = source
  let explicit = false
  let requested = null
  let note = null

  const full = source.match(/(?:tanggal\s+)?(\d{1,2})\s+([a-z]+)\s+(\d{4})/iu)
  const monthOnly = !full && source.match(/(?:tanggal\s+)?(\d{1,2})\s+([a-z]+)/iu)
  const dayOnly = !full && !monthOnly && source.match(/\btanggal\s+(\d{1,2})\b/iu)
  const relative = !full && !monthOnly && !dayOnly && source.match(/\b(hari ini|kemarin)\b/iu)

  if (full) {
    const month = parseIndonesianMonth(full[2])
    if (!month) return { ok: false, code: 'invalid_date', message: 'Nama bulan tidak dikenali. Gunakan contoh: 5 Agustus 2026.' }
    requested = { year: Number(full[3]), month, day: Number(full[1]) }
    selected = jakartaNoon(requested.year, requested.month, requested.day); cleaned = source.replace(full[0], ' '); explicit = true
  } else if (monthOnly) {
    const month = parseIndonesianMonth(monthOnly[2])
    if (!month) return { ok: false, code: 'invalid_date', message: 'Tanggal ambigu. Gunakan format lengkap, misalnya 5 Agustus 2026.' }
    requested = { year: Number(parts.year), month, day: Number(monthOnly[1]) }
    selected = jakartaNoon(requested.year, requested.month, requested.day); cleaned = source.replace(monthOnly[0], ' '); explicit = true
  } else if (dayOnly) {
    requested = { year: Number(parts.year), month: Number(parts.month), day: Number(dayOnly[1]) }
    selected = jakartaNoon(requested.year, requested.month, requested.day); cleaned = source.replace(dayOnly[0], ' '); explicit = true
    if (selected > today) {
      const previous = Number(parts.month) === 1 ? { year: Number(parts.year) - 1, month: 12 } : { year: Number(parts.year), month: Number(parts.month) - 1 }
      selected = jakartaNoon(previous.year, previous.month, Number(dayOnly[1]))
      requested = { ...previous, day: Number(dayOnly[1]) }
      note = `Tanggal ${dayOnly[1]} ditafsirkan sebagai bulan sebelumnya karena tanggal tersebut belum terjadi pada bulan berjalan.`
    }
  } else if (relative) {
    if (relative[1].toLocaleLowerCase('id-ID') === 'kemarin') selected = new Date(today.getTime() - 86_400_000)
    cleaned = source.replace(relative[0], ' '); explicit = true
  }

  const selectedParts = jakartaParts(selected, timezone)
  if (Number.isNaN(selected.getTime()) || (requested && (Number(selectedParts.year) !== requested.year || Number(selectedParts.month) !== requested.month || Number(selectedParts.day) !== requested.day))) return { ok: false, code: 'invalid_date', message: 'Tanggal transaksi tidak valid.' }
  if (selected > today) return { ok: false, code: 'future_date', message: 'Tanggal transaksi tidak boleh berada di masa depan.' }
  const ageDays = Math.floor((today - selected) / 86_400_000)
  if (ageDays > limitDays) return { ok: false, code: 'too_old', message: `Tanggal transaksi maksimal ${limitDays} hari ke belakang.` }
  const effective = explicit ? selected : now
  return { ok: true, text: cleaned.replace(/\s+/g, ' ').trim(), date: toJakartaIso(effective, timezone), explicit, ageDays, note }
}

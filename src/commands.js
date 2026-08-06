import { currentMonth, formatDateTime, formatRupiah, getDayRange, getMonthRange, monthName, parseIndonesianMonth, toJakartaIso } from './formatter.js'

const HELP = `📒 *Catatan Pengeluaran Keluarga*

Kirim satu pengeluaran per pesan, misalnya:
• makan siang 25rb
• Rp50.000 bensin
• belanja bulanan 1,5jt

Perintah:
• bantuan
• rekap hari ini
• rekap bulan ini
• rekap Agustus 2026
• riwayat
• riwayat saya
• hapus terakhir
• ping`

export function parseCommand(text) {
  const normalized = String(text ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('id-ID')
  if (['bantuan', 'ping', 'riwayat', 'riwayat saya', 'hapus terakhir', 'rekap hari ini', 'rekap bulan ini'].includes(normalized)) {
    return { name: normalized }
  }
  const confirmation = normalized.match(/^konfirmasi hapus (\d+)$/u)
  if (confirmation) return { name: 'konfirmasi hapus', id: Number(confirmation[1]) }
  const recap = normalized.match(/^rekap ([a-z]+) (\d{4})$/u)
  if (recap) return { name: 'rekap bulan', monthName: recap[1], year: Number(recap[2]) }
  return null
}

function categoryLines(categories, total, withPercentages) {
  if (categories.length === 0) return ['• Belum ada transaksi.']
  return categories.map((item) => {
    const percentage = withPercentages && total > 0 ? ` (${((item.total / total) * 100).toFixed(1).replace('.', ',')}%)` : ''
    return `• ${item.category}: ${formatRupiah(item.total)}${percentage}`
  })
}

function transactionLines(transactions) {
  if (transactions.length === 0) return ['• Belum ada transaksi.']
  return transactions.map((item) => `• #${item.id} ${item.description} — ${formatRupiah(item.amount)}`)
}

function formatSummary(summary, title, withPercentages = false) {
  const lines = [
    `📊 *${title}*`,
    '',
    `Total: *${formatRupiah(summary.total)}*`,
    `Jumlah transaksi: ${summary.count}`,
    '',
    '*Per kategori:*',
    ...categoryLines(summary.categories, summary.total, withPercentages),
    '',
    '*5 transaksi terbesar:*',
    ...transactionLines(summary.topTransactions),
  ]
  if (withPercentages && summary.topRecorder) {
    const name = summary.topRecorder.sender_name || 'Anggota keluarga'
    lines.push('', `Paling banyak mencatat: *${name}* (${summary.topRecorder.count} transaksi)`)
  }
  return lines.join('\n')
}

/** Membuat handler command dengan konfirmasi hapus yang terikat pengirim dan kedaluwarsa. */
export function createCommandHandler({ db, timezone = 'Asia/Jakarta', clock = () => new Date(), isWhatsappConnected = () => false }) {
  const pendingDeletes = new Map()

  return async function handleCommand(text, sender) {
    const command = parseCommand(text)
    if (!command) return null
    const now = clock()

    if (command.name === 'bantuan') return HELP
    if (command.name === 'ping') {
      const database = db.ping() ? 'ok' : 'bermasalah'
      const whatsapp = isWhatsappConnected() ? 'terhubung' : 'belum terhubung'
      return `pong\nWhatsApp: ${whatsapp}\nDatabase: ${database}`
    }
    if (command.name === 'rekap hari ini') {
      const range = getDayRange(now, timezone)
      return formatSummary(db.getSummary(range.start, range.end), 'Rekap Hari Ini')
    }
    if (command.name === 'rekap bulan ini') {
      const value = currentMonth(now, timezone)
      const range = getMonthRange(value.year, value.month)
      return formatSummary(db.getSummary(range.start, range.end), `Rekap ${monthName(value.month)} ${value.year}`, true)
    }
    if (command.name === 'rekap bulan') {
      const month = parseIndonesianMonth(command.monthName)
      if (!month || command.year < 2000 || command.year > 2100) return 'Bulan atau tahun tidak valid. Contoh: rekap Agustus 2026.'
      const range = getMonthRange(command.year, month)
      return formatSummary(db.getSummary(range.start, range.end), `Rekap ${monthName(month)} ${command.year}`, true)
    }
    if (command.name === 'riwayat' || command.name === 'riwayat saya') {
      const mine = command.name === 'riwayat saya'
      const items = db.getRecent(10, mine ? sender.number : null)
      const title = mine ? 'Riwayat Saya' : 'Riwayat Keluarga'
      const lines = items.length === 0
        ? ['• Belum ada transaksi.']
        : items.map((item) => `• #${item.id} ${formatDateTime(item.transaction_date, timezone)}\n  ${item.description} — ${formatRupiah(item.amount)} (${item.category})`)
      return `🧾 *${title}*\n\n${lines.join('\n')}`
    }
    if (command.name === 'hapus terakhir') {
      const transaction = db.getLastOwned(sender.number)
      if (!transaction) return 'Tidak ada transaksi milik Anda yang dapat dihapus.'
      pendingDeletes.set(sender.number, { id: transaction.id, expiresAt: now.getTime() + 5 * 60_000 })
      return `Transaksi terakhir Anda adalah #${transaction.id}: ${transaction.description} (${formatRupiah(transaction.amount)}).\n\nKetik *konfirmasi hapus ${transaction.id}* dalam 5 menit untuk menghapusnya.`
    }
    if (command.name === 'konfirmasi hapus') {
      const pending = pendingDeletes.get(sender.number)
      pendingDeletes.delete(sender.number)
      if (!pending || pending.id !== command.id) return 'Tidak ada permintaan hapus yang cocok. Ketik *hapus terakhir* terlebih dahulu.'
      if (pending.expiresAt < now.getTime()) return 'Konfirmasi hapus sudah kedaluwarsa. Ketik *hapus terakhir* lagi.'
      if (!db.getActiveOwned(command.id, sender.number)) return 'Transaksi tidak ditemukan atau bukan milik Anda.'
      const deleted = db.softDeleteOwned(command.id, sender.number, toJakartaIso(now, timezone))
      return deleted ? `🗑️ Transaksi #${command.id} berhasil dihapus.` : 'Transaksi tidak dapat dihapus. Silakan coba lagi.'
    }
    return null
  }
}

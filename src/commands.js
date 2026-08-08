import fs from 'node:fs'
import { ACCOUNTS, normalizeAccount } from './accounts.js'
import { createVerifiedBackup } from './backup.js'
import { normalizeExpenseCategory } from './category-aliases.js'
import { categorizeExpense } from './categorizer.js'
import { writeCsvExport } from './csv-export.js'
import { parseExpense } from './expense-parser.js'
import {
  capitalizeDescription, currentMonth, formatDate, formatDateTime, formatPercentage, formatRupiah,
  getDayRange, getMonthRange, monthName, parseIndonesianMonth, previousMonth, toJakartaIso,
} from './formatter.js'
import { parseTransactionDate } from './transaction-date.js'

const HELP = `📒 *Catatan Keuangan Keluarga*

Pilih panduan:
• bantuan transaksi
• bantuan anggaran
• bantuan laporan
• bantuan tagihan
• bantuan admin`

const HELP_SECTIONS = {
  transaksi: `*Transaksi*
• makan 25rb via cash
• pemasukan gaji 5jt
• transfer bca ke gopay 200rb
• kemarin makan 35rb
• detail 125
• edit 125 nominal 35rb
• hapus terakhir`,
  anggaran: `*Anggaran*
• atur anggaran makanan 2jt
• anggaran bulan ini
• anggaran Agustus 2026
• hapus anggaran makanan`,
  laporan: `*Laporan*
• rekap hari ini
• rekap bulan ini
• rekap akun bulan ini
• bandingkan bulan ini
• riwayat / riwayat saya
• export bulan ini`,
  tagihan: `*Tagihan rutin*
• tambah tagihan listrik tanggal 5 estimasi 400rb
• daftar tagihan
• detail tagihan 1
• bayar tagihan 1
• aktifkan/nonaktifkan tagihan 1`,
  admin: `*Admin*
• export semua
• status backup
• backup sekarang`,
}

function normalize(text) { return String(text ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('id-ID') }

function parsePeriodText(value, now, timezone) {
  const text = normalize(value)
  if (!text || text === 'bulan ini') return currentMonth(now, timezone)
  const match = text.match(/^([a-z]+) (\d{4})$/u)
  const month = match ? parseIndonesianMonth(match[1]) : null
  if (!month || Number(match[2]) < 2000 || Number(match[2]) > 2100) return null
  return { year: Number(match[2]), month }
}

function parseAmount(value, maxAmount) {
  const parsed = parseExpense(`nominal ${value}`, { maxAmount })
  return parsed.ok ? parsed.amount : null
}

function transactionLines(items) {
  return items.length ? items.map((item) => `• #${item.id} ${item.description} — ${formatRupiah(item.amount)}`) : ['• Belum ada transaksi.']
}

export function formatFinancialSummary(summary, title) {
  const categories = summary.expenseCategories.length
    ? summary.expenseCategories.map((item) => `• ${item.category}: ${formatRupiah(item.total)} (${formatPercentage(item.total / summary.expense * 100)})`)
    : ['• Belum ada pengeluaran.']
  return [`📊 *Keuangan ${title}*`, '', `Pemasukan: *${formatRupiah(summary.income)}*`, `Pengeluaran: *${formatRupiah(summary.expense)}*`,
    `Sisa: *${formatRupiah(summary.balance)}*`, '', `Jumlah pemasukan: ${summary.income_count} transaksi`,
    `Jumlah pengeluaran: ${summary.expense_count} transaksi`, '', '*Pengeluaran per kategori:*', ...categories,
    '', '*Pemasukan terbesar:*', ...transactionLines(summary.topIncomes), '', '*Pengeluaran terbesar:*', ...transactionLines(summary.topExpenses),
    ...(summary.topRecorder ? ['', `Paling banyak mencatat: *${summary.topRecorder.sender_name || 'Anggota keluarga'}* (${summary.topRecorder.count} transaksi)`] : [])].join('\n')
}

function budgetText(db, period) {
  const items = db.listBudgets(period.year, period.month)
  if (!items.length) return `💰 *Anggaran ${monthName(period.month)} ${period.year}*\n\nBelum ada anggaran.`
  const blocks = items.map((item) => {
    const percentage = item.amount ? item.spent / item.amount * 100 : 0
    return `*${item.category}*\n${formatRupiah(item.spent)} dari ${formatRupiah(item.amount)}\nTerpakai ${formatPercentage(percentage)}\nSisa ${formatRupiah(item.amount - item.spent)}`
  })
  return `💰 *Anggaran ${monthName(period.month)} ${period.year}*\n\n${blocks.join('\n\n')}`
}

function comparisonText(db, first, second) {
  const a = db.getFinancialSummary(...Object.values(getMonthRange(first.year, first.month)))
  const b = db.getFinancialSummary(...Object.values(getMonthRange(second.year, second.month)))
  const diff = b.expense - a.expense
  const percentage = a.expense === 0 ? null : diff / a.expense * 100
  const left = new Map(a.expenseCategories.map((item) => [item.category, item.total]))
  const right = new Map(b.expenseCategories.map((item) => [item.category, item.total]))
  const changes = [...new Set([...left.keys(), ...right.keys()])].map((category) => ({ category, difference: (right.get(category) ?? 0) - (left.get(category) ?? 0) }))
  const rising = changes.filter((item) => item.difference > 0).sort((x, y) => y.difference - x.difference).slice(0, 5)
  const falling = changes.filter((item) => item.difference < 0).sort((x, y) => x.difference - y.difference).slice(0, 5)
  const rows = (items) => items.length ? items.map((item, index) => `${index + 1}. ${item.category}: ${item.difference > 0 ? '+' : '-'}${formatRupiah(Math.abs(item.difference))}`) : ['• Tidak ada.']
  return [`📈 *Perbandingan Keuangan*`, '', `${monthName(first.month)} ${first.year}: ${formatRupiah(a.expense)}`,
    `${monthName(second.month)} ${second.year}: ${formatRupiah(b.expense)}`, '', `${diff >= 0 ? 'Naik' : 'Turun'}: ${formatRupiah(Math.abs(diff))}`,
    `Perubahan: ${percentage === null ? 'tidak dapat dihitung (pembagi nol)' : `${percentage >= 0 ? '+' : ''}${formatPercentage(percentage)}`}`,
    '', `Pemasukan: ${formatRupiah(a.income)} → ${formatRupiah(b.income)}`, `Sisa: ${formatRupiah(a.balance)} → ${formatRupiah(b.balance)}`,
    '', '*Kenaikan terbesar:*', ...rows(rising), '', '*Kategori yang turun:*', ...rows(falling)].join('\n')
}

export function parseCommand(text) {
  const value = normalize(text)
  if (/^pemasukan\s+/u.test(value)) return null
  if (['bantuan', 'ping', 'riwayat', 'riwayat saya', 'hapus terakhir', 'rekap hari ini', 'rekap bulan ini', 'akun', 'rekap akun', 'rekap akun bulan ini', 'anggaran', 'anggaran bulan ini', 'daftar tagihan', 'status backup', 'backup sekarang'].includes(value)) return { name: value }
  let match = value.match(/^bantuan (transaksi|anggaran|laporan|tagihan|admin)$/u); if (match) return { name: 'bantuan bagian', section: match[1] }
  match = value.match(/^konfirmasi hapus (\d+)$/u); if (match) return { name: 'konfirmasi hapus', id: Number(match[1]) }
  match = value.match(/^detail #?(\d+)$/u); if (match) return { name: 'detail', id: Number(match[1]) }
  match = value.match(/^edit #?(\d+) (nominal|kategori|keterangan|akun|tanggal) (.+)$/u); if (match) return { name: 'edit', id: Number(match[1]), field: match[2], value: match[3] }
  match = value.match(/^(konfirmasi edit|batal edit) #?(\d+)$/u); if (match) return { name: match[1], id: Number(match[2]) }
  match = value.match(/^atur anggaran (.+) (\S+(?:\s*(?:ribu|juta))?)$/u); if (match) return { name: 'atur anggaran', category: match[1], amount: match[2] }
  match = value.match(/^hapus anggaran (.+?)(?: ([a-z]+ \d{4}))?$/u); if (match) return { name: 'hapus anggaran', category: match[1], period: match[2] }
  match = value.match(/^anggaran (.+)$/u); if (match) return { name: 'anggaran periode', period: match[1] }
  match = value.match(/^rekap akun (.+)$/u); if (match) return { name: 'rekap akun periode', period: match[1] }
  match = value.match(/^rekap ([a-z]+) (\d{4})$/u); if (match) return { name: 'rekap bulan', monthName: match[1], year: Number(match[2]) }
  match = value.match(/^transfer (.+?) ke (.+?) (\S+(?:\s*(?:ribu|juta))?)$/u); if (match) return { name: 'transfer', source: match[1], destination: match[2], amount: match[3] }
  match = value.match(/^bandingkan (.+?)(?: dengan (.+))?$/u); if (match) return { name: 'bandingkan', first: match[1], second: match[2] }
  match = value.match(/^tambah tagihan (.+)$/u); if (match) return { name: 'tambah tagihan', value: match[1] }
  match = value.match(/^(detail tagihan|hapus tagihan|nonaktifkan tagihan|aktifkan tagihan) (\d+)$/u); if (match) return { name: match[1], id: Number(match[2]) }
  match = value.match(/^bayar tagihan (\d+)(?: (.+))?$/u); if (match) return { name: 'bayar tagihan', id: Number(match[1]), amount: match[2] }
  match = value.match(/^konfirmasi bayar tagihan (\d+)$/u); if (match) return { name: 'konfirmasi bayar tagihan', id: Number(match[1]) }
  match = value.match(/^export (bulan ini|semua|[a-z]+ \d{4})$/u); if (match) return { name: 'export', period: match[1] }
  return null
}

/** Handler command: seluruh mutation sensitif terikat nomor pengirim dan pending action SQLite. */
export function createCommandHandler({ db, config = {}, timezone = 'Asia/Jakarta', clock = () => new Date(), isWhatsappConnected = () => false }) {
  const maxAmount = config.maxExpenseAmount ?? 1_000_000_000
  const pendingExpiry = (now) => new Date(now.getTime() + 300_000).toISOString()
  return async function handleCommand(text, sender) {
    const command = parseCommand(text); if (!command) return null
    const now = clock(); const nowIso = now.toISOString(); db.cleanupPendingActions(nowIso)
    const current = currentMonth(now, timezone)
    if (command.name === 'bantuan') return HELP
    if (command.name === 'bantuan bagian') return HELP_SECTIONS[command.section]
    if (command.name === 'ping') return `pong\nWhatsApp: ${isWhatsappConnected() ? 'terhubung' : 'belum terhubung'}\nDatabase: ${db.ping() ? 'ok' : 'bermasalah'}`
    if (command.name === 'rekap hari ini') {
      const range = getDayRange(now, timezone); const summary = db.getSummary(range.start, range.end)
      return [`📊 *Rekap Hari Ini*`, '', `Total: *${formatRupiah(summary.total)}*`, `Jumlah transaksi: ${summary.count}`, '', '*Per kategori:*', ...summary.categories.map((x) => `• ${x.category}: ${formatRupiah(x.total)}`), '', '*5 transaksi terbesar:*', ...transactionLines(summary.topTransactions)].join('\n')
    }
    if (['rekap bulan ini', 'rekap bulan'].includes(command.name)) {
      const period = command.name === 'rekap bulan ini' ? current : parsePeriodText(`${command.monthName} ${command.year}`, now, timezone)
      if (!period) return 'Bulan atau tahun tidak valid. Contoh: rekap Agustus 2026.'
      const range = getMonthRange(period.year, period.month)
      return formatFinancialSummary(db.getFinancialSummary(range.start, range.end), `${monthName(period.month)} ${period.year}`)
    }
    if (command.name === 'riwayat' || command.name === 'riwayat saya') {
      const items = db.getRecent(10, command.name.endsWith('saya') ? sender.number : null)
      return `🧾 *${command.name === 'riwayat saya' ? 'Riwayat Saya' : 'Riwayat Keluarga'}*\n\n${items.length ? items.map((x) => `• #${x.id} [${x.transaction_type}] ${formatDateTime(x.transaction_date, timezone)}\n  ${x.description} — ${formatRupiah(x.amount)}`).join('\n') : 'Belum ada transaksi.'}`
    }
    if (command.name === 'detail') {
      const x = db.getTransaction(command.id); if (!x) return 'Transaksi tidak ditemukan.'
      return [`🧾 *Detail Transaksi #${x.id}*`, '', `Jenis: ${{ expense: 'Pengeluaran', income: 'Pemasukan', transfer: 'Transfer' }[x.transaction_type]}`,
        `Keterangan: ${x.description}`, `Kategori: ${x.category}`, `Nominal: ${formatRupiah(x.amount)}`,
        x.transaction_type === 'transfer' ? `Akun: ${x.source_account} → ${x.destination_account}` : `Akun: ${x.account}`,
        `Pencatat: ${x.sender_name || 'Anggota keluarga'}`, `Tanggal: ${formatDateTime(x.transaction_date, timezone)}`].join('\n')
    }
    if (command.name === 'hapus terakhir') {
      const x = db.getLastOwned(sender.number); if (!x) return 'Tidak ada transaksi milik Anda yang dapat dihapus.'
      db.createPendingAction({ senderNumber: sender.number, actionType: 'delete', transactionId: x.id, payload: {}, expiresAt: pendingExpiry(now), createdAt: nowIso })
      return `Transaksi terakhir Anda adalah #${x.id}: ${x.description} (${formatRupiah(x.amount)}).\n\nKetik *konfirmasi hapus ${x.id}* dalam 5 menit.`
    }
    if (command.name === 'konfirmasi hapus') {
      const pending = db.getPendingAction(sender.number, 'delete', command.id)
      if (!pending) return 'Tidak ada permintaan hapus yang cocok atau konfirmasi sudah kedaluwarsa.'
      db.deletePendingAction(pending.id)
      return db.softDeleteOwned(command.id, sender.number, toJakartaIso(now, timezone)) ? `🗑️ Transaksi #${command.id} berhasil dihapus.` : 'Transaksi tidak ditemukan atau bukan milik Anda.'
    }
    if (command.name === 'akun') return `💳 *Akun yang tersedia*\n\n${ACCOUNTS.map((x) => `• ${x}`).join('\n')}`
    if (command.name === 'rekap akun' || command.name === 'rekap akun bulan ini' || command.name === 'rekap akun periode') {
      const period = command.name === 'rekap akun periode' ? parsePeriodText(command.period, now, timezone) : current
      if (!period) return 'Periode tidak valid. Contoh: rekap akun Agustus 2026.'
      const range = getMonthRange(period.year, period.month); const rows = db.getAccountSummary(range.start, range.end)
      return `💳 *Pengeluaran Berdasarkan Akun*\n${monthName(period.month)} ${period.year}\n\n${rows.length ? rows.map((x) => `${x.account}: ${formatRupiah(x.total)}`).join('\n') : 'Belum ada pengeluaran.'}`
    }
    if (command.name === 'transfer') {
      const source = normalizeAccount(command.source); const destination = normalizeAccount(command.destination); const amount = parseAmount(command.amount, maxAmount)
      if (!source || !destination || source === destination || !amount) return 'Format transfer tidak valid. Contoh: transfer bca ke gopay 200rb.'
      const result = db.insertTransaction({ messageId: sender.messageId, senderJid: sender.jid, senderNumber: sender.number, senderName: sender.name,
        description: `Transfer ${source} ke ${destination}`, amount, category: 'Transfer', transactionDate: toJakartaIso(now, timezone), rawMessage: text,
        createdAt: nowIso, transactionType: 'transfer', account: null, sourceAccount: source, destinationAccount: destination })
      return result.inserted ? `✅ *Transfer berhasil dicatat*\n\nID: #${result.transaction.id}\n${source} → ${destination}\nNominal: ${formatRupiah(amount)}` : null
    }
    if (command.name === 'atur anggaran') {
      const category = normalizeExpenseCategory(command.category); const amount = parseAmount(command.amount, maxAmount)
      if (!category || !amount) return 'Kategori atau nominal anggaran tidak valid.'
      const item = db.upsertBudget({ ...current, category, amount, createdBy: sender.number, now: nowIso })
      const spent = db.listBudgets(current.year, current.month).find((x) => x.id === item.id).spent
      return `✅ *Anggaran berhasil ditetapkan*\n\nKategori: ${category}\nPeriode: ${monthName(current.month)} ${current.year}\nAnggaran: ${formatRupiah(amount)}\nTerpakai: ${formatRupiah(spent)}\nSisa: ${formatRupiah(amount - spent)}\nPemakaian: ${formatPercentage(spent / amount * 100)}`
    }
    if (['anggaran', 'anggaran bulan ini', 'anggaran periode'].includes(command.name)) {
      const period = command.name === 'anggaran periode' ? parsePeriodText(command.period, now, timezone) : current
      return period ? budgetText(db, period) : 'Periode tidak valid. Contoh: anggaran Agustus 2026.'
    }
    if (command.name === 'hapus anggaran') {
      let categoryText = command.category; let period = command.period ? parsePeriodText(command.period, now, timezone) : current
      if (!command.period) {
        const periodMatch = categoryText.match(/^(.*) ([a-z]+ \d{4})$/u)
        if (periodMatch && parsePeriodText(periodMatch[2], now, timezone)) { categoryText = periodMatch[1]; period = parsePeriodText(periodMatch[2], now, timezone) }
      }
      const category = normalizeExpenseCategory(categoryText)
      return category && period && db.deleteBudget(period.year, period.month, category) ? `✅ Anggaran ${category} berhasil dihapus.` : 'Anggaran tidak ditemukan atau kategori tidak valid.'
    }
    if (command.name === 'edit') {
      const old = db.getOwnedTransaction(command.id, sender.number); if (!old) return 'Transaksi tidak ditemukan atau bukan milik Anda.'
      let value; let before; let after
      if (command.field === 'nominal') { value = parseAmount(command.value, maxAmount); before = formatRupiah(old.amount); after = value && formatRupiah(value) }
      if (command.field === 'kategori') { value = old.transaction_type === 'expense' ? normalizeExpenseCategory(command.value) : null; before = old.category; after = value }
      if (command.field === 'keterangan') { value = capitalizeDescription(command.value); if (!/\p{L}{2,}/u.test(value)) value = null; before = old.description; after = value }
      if (command.field === 'akun') { value = normalizeAccount(command.value); before = old.account; after = value }
      if (command.field === 'tanggal') { const parsed = parseTransactionDate(command.value, { now, timezone, limitDays: config.backdateLimitDays ?? 90 }); value = parsed.ok ? parsed.date : null; before = formatDate(old.transaction_date, timezone); after = value && formatDate(value, timezone) }
      if (value == null) return 'Nilai perubahan tidak valid atau tidak sesuai jenis transaksi.'
      const field = command.field === 'nominal' ? 'amount' : command.field === 'keterangan' ? 'description' : command.field === 'akun' ? 'account' : command.field === 'tanggal' ? 'transaction_date' : 'category'
      db.createPendingAction({ senderNumber: sender.number, actionType: 'edit', transactionId: old.id, payload: { [field]: value }, expiresAt: pendingExpiry(now), createdAt: nowIso })
      return `✏️ *Konfirmasi Perubahan*\n\nTransaksi: #${old.id}\nPerubahan: ${capitalizeDescription(command.field)}\nSebelum: ${before}\nSesudah: ${after}\n\nBalas: *konfirmasi edit ${old.id}*`
    }
    if (command.name === 'batal edit' || command.name === 'konfirmasi edit') {
      const pending = db.getPendingAction(sender.number, 'edit', command.id)
      if (!pending) return 'Tidak ada permintaan edit yang cocok atau konfirmasi sudah kedaluwarsa.'
      db.deletePendingAction(pending.id)
      if (command.name === 'batal edit') return `Edit transaksi #${command.id} dibatalkan.`
      return db.updateOwnedTransaction(command.id, sender.number, pending.payload, toJakartaIso(now, timezone)) ? `✅ Transaksi #${command.id} berhasil diperbarui.` : 'Transaksi tidak ditemukan atau bukan milik Anda.'
    }
    if (command.name === 'bandingkan') {
      const target = command.first === 'bulan ini' ? current : parsePeriodText(command.first, now, timezone)
      const baseline = command.second ? parsePeriodText(command.second, now, timezone) : target && previousMonth(target.year, target.month)
      return baseline && target ? comparisonText(db, baseline, target) : 'Periode tidak valid. Contoh: bandingkan Agustus 2026 dengan Juli 2026.'
    }
    if (command.name === 'tambah tagihan') {
      const accountMatch = command.value.match(/^(.*?)\s+via\s+(.+)$/u); const account = accountMatch ? normalizeAccount(accountMatch[2]) : config.defaultAccount ?? 'Tidak Ditentukan'
      const core = accountMatch?.[1] ?? command.value; const match = core.match(/^(.*?) tanggal (\d{1,2}) (?:estimasi )?(.+)$/u)
      const amount = match && parseAmount(match[3], maxAmount); const dueDay = match && Number(match[2])
      if (!match || !account || !amount || dueDay < 1 || dueDay > 31) return 'Format tagihan tidak valid. Contoh: tambah tagihan listrik tanggal 5 estimasi 400rb.'
      const bill = db.createRecurringBill({ name: capitalizeDescription(match[1]), estimatedAmount: amount, dueDay, category: categorizeExpense(match[1]), account, createdBy: sender.number, createdAt: nowIso })
      return `✅ Tagihan rutin #${bill.id} berhasil ditambahkan.\n${bill.name} — tanggal ${bill.due_day} — ${formatRupiah(bill.estimated_amount)} (${bill.account})`
    }
    if (command.name === 'daftar tagihan') {
      const bills = db.listRecurringBills(); return `🔔 *Daftar Tagihan*\n\n${bills.length ? bills.map((x) => `#${x.id} ${x.name} — tanggal ${x.due_day} — ${x.is_active ? 'aktif' : 'nonaktif'}`).join('\n') : 'Belum ada tagihan rutin.'}`
    }
    if (command.name === 'detail tagihan') {
      const x = db.getRecurringBill(command.id); return x ? `🔔 *Tagihan #${x.id}*\n\n${x.name}\nEstimasi: ${formatRupiah(x.estimated_amount)}\nJatuh tempo: tanggal ${x.due_day}\nKategori: ${x.category}\nAkun: ${x.account}\nStatus: ${x.is_active ? 'aktif' : 'nonaktif'}` : 'Tagihan tidak ditemukan.'
    }
    if (['hapus tagihan', 'nonaktifkan tagihan', 'aktifkan tagihan'].includes(command.name)) {
      const ok = command.name === 'hapus tagihan' ? db.deleteRecurringBill(command.id, sender.number, nowIso) : db.setRecurringBillActive(command.id, command.name === 'aktifkan tagihan', sender.number, nowIso)
      return ok ? `✅ Tagihan #${command.id} berhasil diperbarui.` : 'Tagihan tidak ditemukan atau bukan milik Anda.'
    }
    if (command.name === 'bayar tagihan') {
      const bill = db.getRecurringBill(command.id); if (!bill) return 'Tagihan tidak ditemukan.'
      if (db.isRecurringBillPaid(bill.id, current.year, current.month)) return 'Tagihan ini sudah dibayar untuk bulan berjalan.'
      const amount = command.amount ? parseAmount(command.amount, maxAmount) : bill.estimated_amount; if (!amount) return 'Nominal pembayaran tidak valid.'
      db.createPendingAction({ senderNumber: sender.number, actionType: 'pay_recurring_bill', transactionId: null, payload: { billId: bill.id, amount }, expiresAt: pendingExpiry(now), createdAt: nowIso })
      return `✅ *Konfirmasi Pembayaran Tagihan*\n\n${bill.name}\nNominal: ${formatRupiah(amount)}\nKategori: ${bill.category}\nAkun: ${bill.account}\n\nBalas: *konfirmasi bayar tagihan ${bill.id}*`
    }
    if (command.name === 'konfirmasi bayar tagihan') {
      const pending = db.getPendingAction(sender.number, 'pay_recurring_bill'); if (!pending || pending.payload.billId !== command.id) return 'Tidak ada konfirmasi pembayaran yang cocok atau sudah kedaluwarsa.'
      const bill = db.getRecurringBill(command.id); db.deletePendingAction(pending.id); if (!bill) return 'Tagihan tidak ditemukan.'
      const result = db.payRecurringBill({ bill, ...current, paidAt: nowIso, transaction: { messageId: `${sender.messageId}:bill:${bill.id}`, senderJid: sender.jid, senderNumber: sender.number, senderName: sender.name,
        description: `Bayar ${bill.name}`, amount: pending.payload.amount, category: bill.category, account: bill.account, transactionType: 'expense', transactionDate: toJakartaIso(now, timezone), rawMessage: text, createdAt: nowIso } })
      return result.inserted ? `✅ Pembayaran tagihan #${bill.id} dicatat sebagai transaksi #${result.transaction.id}.` : 'Tagihan ini sudah dibayar untuk bulan berjalan.'
    }
    if (command.name === 'export') {
      const all = command.period === 'semua'; if (all && !config.adminNumbers?.has(sender.number)) return 'Export semua hanya tersedia untuk admin.'
      const period = all ? null : parsePeriodText(command.period, now, timezone); if (!all && !period) return 'Periode export tidak valid.'
      const range = period && getMonthRange(period.year, period.month); const rows = db.listTransactionsForExport(range?.start, range?.end)
      const filename = all ? 'catatan-keuangan-semua.csv' : `catatan-keuangan-${period.year}-${String(period.month).padStart(2, '0')}.csv`
      const filePath = writeCsvExport(config.exportDir, filename, rows)
      return { document: { filePath, filename, caption: `Export catatan keuangan (${rows.length} transaksi).` }, cleanup: () => fs.unlinkSync(filePath) }
    }
    if (command.name === 'status backup' || command.name === 'backup sekarang') {
      if (!config.adminNumbers?.has(sender.number)) return 'Command ini hanya tersedia untuk admin.'
      if (command.name === 'status backup') { const last = db.getLastBackup(); return last ? `Backup terakhir: ${last.created_at}\nStatus: ${last.status}\nUkuran: ${last.size_bytes} byte` : 'Belum ada backup tercatat.' }
      const result = await createVerifiedBackup({ db, backupDir: config.backupDir, now, timezone, type: 'manual' })
      return `✅ Backup berhasil diverifikasi (${result.sizeBytes} byte).`
    }
    return null
  }
}

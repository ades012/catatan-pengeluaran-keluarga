import fs from 'node:fs'
import { normalizeAccount } from './accounts.js'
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
import { formatInsights, formatProjection, formatStatus, formatWeeklyReport, getFamilyBudgetStatus } from './finance-reports.js'
import { parseSearch } from './search-parser.js'
import { detectDuplicate } from './duplicate-detector.js'

const HELP = `📖 *BANTUAN*

Pilih panduan:
• bantuan transaksi
• bantuan media
• bantuan budget
• bantuan akun
• bantuan utang
• bantuan target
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
  media: `*Input multimodal*
• Kirim foto struk atau screenshot transaksi
• Kirim voice note berisi satu transaksi
• Tempel notifikasi bank/e-wallet
• inbox / detail inbox 15
• simpan / tetap simpan / batal
• proses sebagai struk / proses sebagai transaksi
• pecah struk`,
  anggaran: `*Anggaran*
• atur anggaran makanan 2jt
• anggaran bulan ini
• anggaran Agustus 2026
• hapus anggaran makanan`,
  budget: `*Budget keluarga*
• atur budget bulanan 5jt
• budget
• budget hari ini
• aman berapa hari ini`,
  akun: `*Akun & saldo*
• akun / saldo
• tambah akun Jago bank
• set saldo bca 3jt
• rebuild saldo (admin)`,
  utang: `*Utang & piutang*
• utang ke Budi 500rb
• bayar utang 1 200rb via bca
• piutang Budi 500rb
• terima piutang 2 200rb via bca`,
  target: `*Target tabungan*
• buat target Dana Darurat 10jt
• target
• tambah target 1 500rb dari bca
• hubungkan target 1 ke akun Jago`,
  laporan: `*Laporan*
• rekap hari ini
• rekap bulan ini
• rekap minggu ini
• rekap akun bulan ini
• bandingkan bulan ini
• insight / proyeksi / status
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
• backup sekarang
• rebuild saldo`,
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

function parseDebtInput(value, maxAmount) {
  let core = String(value).trim(); let dueDate = null
  const due = core.match(/\s+jatuh tempo\s+(\d{1,2})\s+([a-z]+)\s+(\d{4})$/iu)
  if (due) {
    const month = parseIndonesianMonth(due[2]); const day = Number(due[1]); const year = Number(due[3])
    if (!month || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return null
    dueDate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`; core = core.slice(0, due.index).trim()
  }
  const match = core.match(/^(.+?)\s+(\d[\d.,]*(?:\s*(?:k|rb|ribu|jt|juta))?)(?:\s+(.+))?$/iu)
  const amount = match && parseAmount(match[2], maxAmount)
  if (!match || !amount || !/\p{L}/u.test(match[1])) return null
  return { personName: capitalizeDescription(match[1]), amount, description: match[3] ? capitalizeDescription(match[3]) : '-', dueDate }
}

function parseGoalInput(value, maxAmount) {
  let core = String(value).trim(); let targetDate = null
  const full = core.match(/\s+deadline\s+(\d{1,2})\s+([a-z]+)\s+(\d{4})$/iu)
  const monthOnly = !full && core.match(/\s+deadline\s+([a-z]+)\s+(\d{4})$/iu)
  if (full || monthOnly) {
    const month = parseIndonesianMonth(full?.[2] ?? monthOnly[1]); const year = Number(full?.[3] ?? monthOnly[2]); const day = full ? Number(full[1]) : new Date(Date.UTC(year, month, 0)).getUTCDate()
    if (!month || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return null
    targetDate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`; core = core.slice(0, (full ?? monthOnly).index).trim()
  }
  const match = core.match(/^(.+?)\s+(\d[\d.,]*(?:\s*(?:k|rb|ribu|jt|juta))?)$/iu); const targetAmount = match && parseAmount(match[2], maxAmount)
  return match && targetAmount ? { name: capitalizeDescription(match[1]), targetAmount, targetDate } : null
}

function formatAccounts(db) {
  const accounts = db.listFinancialAccounts()
  if (!accounts.length) return '🏦 *SALDO AKUN*\n\nBelum ada akun. Gunakan: *tambah akun Jago bank*'
  const total = accounts.reduce((sum, x) => sum + x.current_balance, 0)
  return `🏦 *SALDO AKUN*\n\n${accounts.map((x) => `${x.name}\n${formatRupiah(x.current_balance)}${x.balance_initialized ? '' : '\n⚠️ Belum dikalibrasi'}`).join('\n\n')}\n\n────────────────\nTotal saldo: ${formatRupiah(total)}`
}

function formatDebtList(db, type) {
  const items = db.listDebts(type); const label = type === 'debt' ? 'UTANG' : 'PIUTANG'
  const total = items.reduce((sum, x) => sum + x.remaining_amount, 0)
  return `🤝 *${label}*\n\n${items.length ? items.map((x) => `#${x.id} ${x.person_name}\nSisa ${formatRupiah(x.remaining_amount)}`).join('\n\n') : `Belum ada ${label.toLocaleLowerCase('id-ID')}.`}\n\n────────────────\nTotal ${label.toLocaleLowerCase('id-ID')}: ${formatRupiah(total)}`
}

function formatGoals(db) {
  const goals = db.listGoals()
  return `🎯 *TARGET KEUANGAN*\n\n${goals.length ? goals.map((x) => `${x.status === 'completed' ? '✅ ' : ''}#${x.id} ${x.name}\n${formatRupiah(x.current_amount)} / ${formatRupiah(x.target_amount)}\n${formatPercentage(Math.min(100, x.current_amount / x.target_amount * 100))}`).join('\n\n') : 'Belum ada target aktif.'}`
}

function formatSearchResult(result, label, offset) {
  const blocks = result.rows.map((x) => `#${x.id}\n${formatDate(x.transaction_date)}\n${x.description}\n${x.category}\n${formatRupiah(x.amount)}\n${x.account ?? x.source_account ?? 'Tidak Ditentukan'}`)
  const shown = Math.min(offset + result.rows.length, result.total)
  return `🔎 *Hasil pencarian: ${label}*\n\n${blocks.length ? blocks.join('\n\n') : 'Tidak ada transaksi yang cocok.'}\n\nMenampilkan ${shown} dari ${result.total} transaksi.${shown < result.total ? '\nKetik *cari berikutnya*.' : ''}`
}

export function parseCommand(text) {
  const value = normalize(text)
  if (/^pemasukan\s+/u.test(value)) return null
  if (['bantuan', 'ping', 'riwayat', 'riwayat saya', 'hapus terakhir', 'rekap hari ini', 'rekap bulan ini', 'rekap minggu ini', 'rekap minggu lalu', 'akun', 'saldo', 'saldo akun', 'rekap akun', 'rekap akun bulan ini', 'anggaran', 'anggaran bulan ini', 'budget', 'budget bulan ini', 'budget keluarga', 'budget hari ini', 'aman berapa hari ini', 'utang', 'daftar utang', 'piutang', 'daftar piutang', 'target', 'daftar target', 'insight', 'insight bulan ini', 'proyeksi', 'proyeksi bulan ini', 'status', 'status sistem', 'rekonsiliasi', 'aturan notifikasi', 'inbox', 'simpan', 'batal', 'tetap simpan', 'konfirmasi import', 'pecah struk', 'konfirmasi pecah struk', 'cari berikutnya', 'daftar tagihan', 'status backup', 'backup sekarang', 'rebuild saldo', 'konfirmasi rebuild saldo'].includes(value)) return { name: value }
  let match = value.match(/^bantuan (transaksi|media|anggaran|budget|akun|utang|target|laporan|tagihan|admin)$/u); if (match) return { name: 'bantuan bagian', section: match[1] }
  match = value.match(/^tambah akun (.+) (cash|bank|ewallet|credit card|credit_card|other)$/u); if (match) return { name: 'tambah akun', account: match[1], accountType: match[2].replace(' ', '_') }
  match = value.match(/^set saldo (.+) (\S+(?:\s*(?:ribu|juta))?)$/u); if (match) return { name: 'set saldo', account: match[1], amount: match[2] }
  match = value.match(/^(utang ke|piutang) (.+)$/u); if (match) return { name: match[1] === 'utang ke' ? 'buat utang' : 'buat piutang', value: match[2] }
  match = value.match(/^(bayar utang|terima piutang) (\d+) (.+?) via (.+)$/u); if (match) return { name: match[1], id: Number(match[2]), amount: match[3], account: match[4] }
  match = value.match(/^konfirmasi (bayar utang|terima piutang) (\d+)$/u); if (match) return { name: `konfirmasi ${match[1]}`, id: Number(match[2]) }
  match = value.match(/^detail (utang|piutang) (\d+)$/u); if (match) return { name: 'detail debt', type: match[1] === 'utang' ? 'debt' : 'receivable', id: Number(match[2]) }
  match = value.match(/^hapus (utang|piutang) (\d+)$/u); if (match) return { name: 'hapus debt', type: match[1] === 'utang' ? 'debt' : 'receivable', id: Number(match[2]) }
  match = value.match(/^konfirmasi hapus (utang|piutang) (\d+)$/u); if (match) return { name: 'konfirmasi hapus debt', type: match[1] === 'utang' ? 'debt' : 'receivable', id: Number(match[2]) }
  match = value.match(/^buat target (.+)$/u); if (match) return { name: 'buat target', value: match[1] }
  match = value.match(/^tambah target (\d+) (.+?)(?: dari (.+))?$/u); if (match) return { name: 'tambah target', id: Number(match[1]), amount: match[2], account: match[3] }
  match = value.match(/^tambah tabungan (.+?) (\S+(?:\s*(?:ribu|juta))?)(?: dari (.+))?$/u); if (match) return { name: 'tambah tabungan', goal: match[1], amount: match[2], account: match[3] }
  match = value.match(/^hubungkan target (\d+) ke akun (.+)$/u); if (match) return { name: 'hubungkan target', id: Number(match[1]), account: match[2] }
  match = value.match(/^(?:atur budget bulanan|atur budget keluarga|budget keluarga) (.+)$/u); if (match) return { name: 'atur family budget', amount: match[1] }
  match = value.match(/^cari (.+)$/u); if (match) return { name: 'cari', query: match[1] }
  match = value.match(/^(detail inbox|simpan inbox|hapus inbox) (\d+)$/u); if (match) return { name: match[1], id: Number(match[2]) }
  match = value.match(/^pilih (\d+)$/u); if (match) return { name: 'pilih total', index: Number(match[1]) }
  match = value.match(/^akun (.+)$/u); if (match) return { name: 'ubah inbox akun', value: match[1] }
  match = value.match(/^kategori (.+)$/u); if (match) return { name: 'ubah inbox kategori', value: match[1] }
  match = value.match(/^ubah nominal (.+)$/u); if (match) return { name: 'ubah inbox nominal', value: match[1] }
  match = value.match(/^proses sebagai (struk|transaksi)$/u); if (match) return { name: 'ubah klasifikasi inbox', value: match[1] }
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
    if (command.name === 'status sistem') {
      if (!config.adminNumbers?.has(sender.number)) return 'Command ini hanya tersedia untuk admin.'
      return `🛠️ *STATUS SISTEM*\n\nOCR: ${config.ocrEnabled ? 'Ready (local)' : 'Disabled'}\nSpeech-to-text: ${config.sttEnabled ? 'Configured' : 'Disabled'}\nSTT model: ${config.sttReady?.() ? 'Loaded' : 'Belum tersedia'}\nDashboard: ${config.dashboardEnabled ? 'Enabled' : 'Disabled'}\nMedia storage: ${config.mediaStorageEnabled ? 'Archive enabled' : 'Temporary only'}\nDatabase: ${db.ping() ? 'OK' : 'Error'}`
    }
    if (command.name === 'aturan notifikasi') {
      if (!config.adminNumbers?.has(sender.number)) return 'Command ini hanya tersedia untuk admin.'
      return '🏦 *ATURAN NOTIFIKASI*\n\nParser generik aktif untuk debit, kredit, transfer, QRIS, dan e-wallet. Pola bersifat internal/terbatas; regex arbitrer dari chat tidak dijalankan.'
    }
    if (command.name === 'rekonsiliasi') {
      const rows = db.reconcileAccounts()
      if (!rows.length) return '🔍 *REKONSILIASI*\n\nBelum ada akun.'
      return `🔍 *REKONSILIASI*\n\n${rows.map((row) => {
        const issues = []
        if (!row.balance_initialized) issues.push('Perlu verifikasi saldo aktual')
        if (row.current_balance !== row.ledger_balance) issues.push(`Saldo berbeda dari ledger (${formatRupiah(row.ledger_balance)})`)
        if (row.current_balance < 0 && row.account_type !== 'credit_card') issues.push('Saldo negatif perlu diperiksa')
        if (row.possible_duplicates) issues.push(`Ada ${row.possible_duplicates} sumber yang perlu ditinjau`)
        return `*${row.name}*\nSaldo sistem: ${formatRupiah(row.current_balance)}\n${issues.length ? `⚠️ ${issues.join('; ')}` : '✅ Konsisten'}`
      }).join('\n\n')}\n\nTidak ada koneksi atau login ke internet banking.`
    }
    if (command.name === 'inbox') {
      const rows = db.listInbox(sender.number, { all: config.adminNumbers?.has(sender.number) })
      return `📥 *INBOX TRANSAKSI*\n\n${rows.length ? rows.map((row) => `#${row.id}\n${row.source_type}\n${row.extractedData.merchant || row.extractedData.description || 'Perlu review'}\n${row.extractedData.amount ? formatRupiah(row.extractedData.amount) : 'Nominal belum jelas'}\nMenunggu konfirmasi`).join('\n\n') : 'Tidak ada transaksi yang menunggu konfirmasi.'}`
    }
    if (command.name === 'detail inbox') {
      const row = db.getInbox(command.id, sender.number); if (!row) return 'Inbox tidak ditemukan atau bukan milik kamu.'
      return `📥 *DETAIL INBOX #${row.id}*\n\nSumber: ${row.source_type}\nMerchant: ${row.extractedData.merchant || '-'}\nKeterangan: ${row.extractedData.description || '-'}\nNominal: ${row.extractedData.amount ? formatRupiah(row.extractedData.amount) : 'Belum jelas'}\nKategori: ${row.extractedData.category || '-'}\nAkun: ${row.extractedData.account || '-'}\nKualitas: ${row.extractedData.qualityLevel || 'low'}\nStatus: ${row.status}`
    }
    if (['pilih total', 'ubah inbox akun', 'ubah inbox kategori', 'ubah inbox nominal', 'ubah klasifikasi inbox'].includes(command.name)) {
      const row = db.getLatestPendingInbox(sender.number); if (!row) return 'Tidak ada inbox pending untuk diubah.'
      const data = { ...row.extractedData }
      if (command.name === 'pilih total') { const amount = data.totalCandidates?.[command.index - 1]; if (!amount) return 'Pilihan total tidak valid.'; data.amount = amount; data.qualityLevel = 'medium' }
      if (command.name === 'ubah inbox akun') { const account = db.resolveAccountName(command.value) ?? normalizeAccount(command.value); if (!account) return 'Akun tidak dikenal.'; data.account = account }
      if (command.name === 'ubah inbox kategori') { const category = normalizeExpenseCategory(command.value); if (!category) return 'Kategori tidak dikenal.'; data.category = category }
      if (command.name === 'ubah inbox nominal') { const amount = parseAmount(command.value, maxAmount); if (!amount) return 'Nominal tidak valid.'; data.amount = amount }
      let sourceType = null
      if (command.name === 'ubah klasifikasi inbox') {
        const candidate = data.classificationCandidates?.[command.value]
        if (!candidate) return 'Hasil gambar tidak memiliki kandidat untuk klasifikasi tersebut.'
        Object.assign(data, candidate, { classificationUnknown: false, forcedClassification: command.value })
        delete data.classificationCandidates
        sourceType = command.value === 'struk' ? 'receipt' : 'screenshot'
      }
      db.updateInboxData(row.id, sender.number, data, nowIso, sourceType)
      return `✅ Inbox #${row.id} diperbarui. Balas *simpan* jika data sudah benar.`
    }
    if (command.name === 'hapus inbox' || command.name === 'batal') {
      const row = command.name === 'batal' ? db.getLatestPendingInbox(sender.number) : db.getInbox(command.id, sender.number)
      if (!row || !db.setInboxStatus(row.id, sender.number, 'cancelled', nowIso)) return 'Inbox tidak ditemukan atau sudah tidak pending.'
      return `✅ Inbox #${row.id} dibatalkan.`
    }
    if (command.name === 'konfirmasi import') {
      const row = db.getLatestPendingInbox(sender.number); if (!row?.extractedData.itemsToImport) return 'Tidak ada import statement yang menunggu konfirmasi.'
      const seen = new Set()
      for (const item of row.extractedData.itemsToImport) {
        const key = `${item.transactionType}|${item.amount}|${item.transactionDate}|${item.description.toLocaleLowerCase('id-ID')}`
        if (seen.has(key) || detectDuplicate(db, { ...item, senderNumber: sender.number }, { windowMinutes: config.duplicateWindowMinutes }).level !== 'none') return '⚠️ Import dibatalkan karena ada baris duplikat atau kemungkinan duplikat.'
        seen.add(key)
      }
      try {
        const items = db.importTransactionsAtomic({ items: row.extractedData.itemsToImport, sender, messageIdPrefix: sender.messageId, sourceMessageId: row.source_message_id, now: nowIso })
        db.setInboxStatus(row.id, sender.number, 'confirmed', nowIso); return `✅ ${items.length} transaksi statement berhasil diimpor secara atomik.`
      } catch (error) { return `⚠️ Import dibatalkan seluruhnya: ${error.message}` }
    }
    if (command.name === 'pecah struk') {
      const row = db.getLatestPendingInbox(sender.number); const data = row?.extractedData
      if (!row || row.source_type !== 'receipt' || !data.items?.length) return 'Item struk belum berhasil dibaca.'
      const total = data.items.reduce((sum, item) => sum + item.amount, 0)
      if (!data.amount || Math.abs(total - data.amount) > (config.receiptItemTolerance ?? 1000)) return `⚠️ Total item ${formatRupiah(total)} tidak cocok dengan total struk ${data.amount ? formatRupiah(data.amount) : 'yang belum jelas'}. Struk tidak dapat dipecah otomatis.`
      return `🧾 *ITEM STRUK*\n\n${data.items.map((item, index) => `${index + 1}. ${item.description} — ${formatRupiah(item.amount)}`).join('\n')}\n\nTotal item: ${formatRupiah(total)}\n\nBalas: *konfirmasi pecah struk*`
    }
    if (command.name === 'konfirmasi pecah struk') {
      const row = db.getLatestPendingInbox(sender.number); const data = row?.extractedData
      if (!row || row.source_type !== 'receipt' || !data.items?.length) return 'Tidak ada item struk yang menunggu konfirmasi.'
      const total = data.items.reduce((sum, item) => sum + item.amount, 0)
      if (!data.amount || Math.abs(total - data.amount) > (config.receiptItemTolerance ?? 1000)) return 'Total item tidak cocok; pemecahan dibatalkan.'
      const items = data.items.map((item) => ({ description: item.description, amount: item.amount, category: categorizeExpense(item.description), transactionType: 'expense', transactionDate: data.transactionDate || toJakartaIso(now, timezone), account: data.account || config.defaultAccount, qualityLevel: 'medium', merchant: data.merchant }))
      try { const saved = db.importTransactionsAtomic({ items, sender, messageIdPrefix: `${sender.messageId}:split`, sourceMessageId: row.source_message_id, now: nowIso, sourceType: 'receipt' }); db.setInboxStatus(row.id, sender.number, 'confirmed', nowIso); return `✅ Struk dipecah menjadi ${saved.length} transaksi.` }
      catch (error) { return `⚠️ Pemecahan dibatalkan seluruhnya: ${error.message}` }
    }
    if (['simpan', 'simpan inbox', 'tetap simpan'].includes(command.name)) {
      const row = command.name === 'simpan inbox' ? db.getInbox(command.id, sender.number) : db.getLatestPendingInbox(sender.number)
      if (!row) return 'Inbox tidak ditemukan atau bukan milik kamu.'
      if (row.extractedData.itemsToImport) return 'Gunakan *konfirmasi import* untuk statement.'
      if (!row.extractedData.amount || !row.extractedData.description || !row.extractedData.transactionType) return 'Data belum lengkap. Perbaiki nominal/keterangan sebelum disimpan.'
      try {
        const result = db.confirmInbox({ id: row.id, sender, messageId: sender.messageId, now: nowIso, transactionDate: toJakartaIso(now, timezone), force: command.name === 'tetap simpan' })
        if (!result.inserted) return result.reason === 'possible_duplicate' ? `⚠️ Kemungkinan duplikat transaksi #${result.duplicateId}. Balas *tetap simpan* atau *batal*.` : 'Inbox tidak dapat disimpan atau sudah diproses.'
        return `✅ Transaksi dari inbox berhasil dicatat.\n\nID: #${result.transaction.id}\nKeterangan: ${result.transaction.description}\nNominal: ${formatRupiah(result.transaction.amount)}`
      } catch (error) { return `⚠️ ${error.message}` }
    }
    if (['akun', 'saldo', 'saldo akun'].includes(command.name)) return formatAccounts(db)
    if (command.name === 'tambah akun') {
      try {
        const account = db.createFinancialAccount({ name: capitalizeDescription(command.account), accountType: command.accountType, createdBy: sender.number, createdAt: nowIso })
        return `✅ *Akun berhasil ditambahkan*\n\n${account.name}\nJenis: ${account.account_type}\nSaldo: ${formatRupiah(account.current_balance)}\n\nKalibrasi dengan: *set saldo ${account.name} <nominal>*`
      } catch (error) { return `⚠️ ${error.message}` }
    }
    if (command.name === 'set saldo') {
      const account = db.resolveAccountName(command.account); const amount = parseAmount(command.amount, maxAmount)
      if (!account || amount == null) return 'Akun atau nominal tidak valid.'
      try {
        const result = db.setAccountBalance({ name: account, targetBalance: amount, sender, messageId: sender.messageId, now: nowIso, transactionDate: toJakartaIso(now, timezone) })
        return `✅ *Saldo ${result.account.name} dikoreksi*\n\nSaldo sebelumnya: ${formatRupiah(result.account.current_balance - result.delta)}\nSaldo aktual: ${formatRupiah(result.account.current_balance)}\nPenyesuaian: ${result.delta >= 0 ? '+' : '-'}${formatRupiah(Math.abs(result.delta))}`
      } catch (error) { return `⚠️ ${error.message}` }
    }
    if (command.name === 'rebuild saldo') {
      if (!config.adminNumbers?.has(sender.number)) return 'Command ini hanya tersedia untuk admin.'
      db.createPendingAction({ senderNumber: sender.number, actionType: 'rebuild_balance', payload: {}, expiresAt: pendingExpiry(now), createdAt: nowIso })
      return '⚠️ *Rebuild seluruh saldo akun?*\n\nPerintah ini akan menghitung ulang saldo berdasarkan ledger.\n\nBalas: *konfirmasi rebuild saldo*'
    }
    if (command.name === 'konfirmasi rebuild saldo') {
      if (!config.adminNumbers?.has(sender.number)) return 'Command ini hanya tersedia untuk admin.'
      const pending = db.getPendingAction(sender.number, 'rebuild_balance'); if (!pending) return 'Konfirmasi rebuild tidak ditemukan atau sudah kedaluwarsa.'
      db.deletePendingAction(pending.id); const result = db.rebuildAccountBalances({ changedBy: sender.number, now: nowIso })
      const details = result.corrections.length ? `\n\n⚠️ Ditemukan koreksi saldo:\n${result.corrections.map((x) => `${x.name}\nSebelum: ${formatRupiah(x.before)}\nSesudah: ${formatRupiah(x.after)}`).join('\n\n')}` : '\nTidak ditemukan inconsistency.'
      return `✅ Saldo seluruh akun berhasil dihitung ulang.\n\n${result.checked} akun diperiksa.${details}`
    }
    if (command.name === 'buat utang' || command.name === 'buat piutang') {
      const parsed = parseDebtInput(command.value, maxAmount); if (!parsed) return 'Format tidak valid. Contoh: utang ke Budi 500rb jatuh tempo 30 Agustus 2026.'
      const type = command.name === 'buat utang' ? 'debt' : 'receivable'; const item = db.createDebt({ type, ...parsed, createdBy: sender.number, now: nowIso })
      return `✅ *${type === 'debt' ? 'Utang' : 'Piutang'} dicatat*\n\n#${item.id} ${item.person_name}\nNominal: ${formatRupiah(item.original_amount)}\nSisa: ${formatRupiah(item.remaining_amount)}\nStatus: Belum Lunas${item.due_date ? `\nJatuh tempo: ${formatDate(item.due_date, timezone)}` : ''}`
    }
    if (['utang', 'daftar utang', 'piutang', 'daftar piutang'].includes(command.name)) return formatDebtList(db, command.name.includes('piutang') ? 'receivable' : 'debt')
    if (command.name === 'bayar utang' || command.name === 'terima piutang') {
      const type = command.name === 'bayar utang' ? 'debt' : 'receivable'; const debt = db.getDebt(command.id, type)
      const amount = parseAmount(command.amount, maxAmount); const account = db.resolveAccountName(command.account) ?? normalizeAccount(command.account)
      if (!debt || !amount || !account) return 'Data pembayaran atau akun tidak valid.'
      if (amount > debt.remaining_amount) return `Nominal melebihi sisa ${formatRupiah(debt.remaining_amount)}.`
      const actionType = type === 'debt' ? 'pay_debt' : 'receive_receivable'
      db.createPendingAction({ senderNumber: sender.number, actionType, payload: { debtId: debt.id, amount, account }, expiresAt: pendingExpiry(now), createdAt: nowIso })
      return `*Konfirmasi ${type === 'debt' ? 'pembayaran utang' : 'penerimaan piutang'} #${debt.id}*\n\n${debt.person_name}\nNominal: ${formatRupiah(amount)}\n${type === 'debt' ? 'Dari' : 'Ke'}: ${account}\n\nBalas: *konfirmasi ${command.name} ${debt.id}*`
    }
    if (command.name === 'konfirmasi bayar utang' || command.name === 'konfirmasi terima piutang') {
      const type = command.name.includes('utang') ? 'debt' : 'receivable'; const actionType = type === 'debt' ? 'pay_debt' : 'receive_receivable'
      const pending = db.getPendingAction(sender.number, actionType); if (!pending || pending.payload.debtId !== command.id) return 'Konfirmasi tidak ditemukan atau sudah kedaluwarsa.'
      try {
        const result = db.payDebt({ debtId: command.id, amount: pending.payload.amount, account: pending.payload.account, sender,
          messageId: `${sender.messageId}:${actionType}:${command.id}`, now: nowIso, transactionDate: toJakartaIso(now, timezone) })
        db.deletePendingAction(pending.id)
        const balance = db.getFinancialAccount(pending.payload.account); const warning = config.accountBalanceWarningEnabled && balance?.current_balance < 0 ? `\n\n⚠️ Saldo ${balance.name} menjadi ${formatRupiah(balance.current_balance)}.` : ''
        return `✅ ${type === 'debt' ? 'Pembayaran utang' : 'Penerimaan piutang'} berhasil dicatat.\nSisa: ${formatRupiah(result.debt.remaining_amount)}\nStatus: ${result.debt.status === 'paid' ? 'Lunas' : 'Sebagian'}${warning}`
      } catch (error) { return `⚠️ ${error.message}` }
    }
    if (command.name === 'detail debt') {
      const item = db.getDebt(command.id, command.type); if (!item) return 'Utang/piutang tidak ditemukan.'
      const payments = db.getDebtPayments(item.id)
      return `🤝 *Detail ${item.type === 'debt' ? 'Utang' : 'Piutang'} #${item.id}*\n\n${item.person_name}\n${item.description}\nAwal: ${formatRupiah(item.original_amount)}\nSisa: ${formatRupiah(item.remaining_amount)}\nStatus: ${item.status}\n\n*Histori:*\n${payments.length ? payments.map((x) => `• ${formatDate(x.created_at, timezone)} ${formatRupiah(x.amount)} via ${x.account}`).join('\n') : 'Belum ada pembayaran.'}`
    }
    if (command.name === 'hapus debt') {
      const item = db.getDebt(command.id, command.type); if (!item || item.created_by !== sender.number) return 'Data tidak ditemukan atau bukan milik Anda.'
      db.createPendingAction({ senderNumber: sender.number, actionType: 'delete_debt', payload: { id: item.id, type: item.type }, expiresAt: pendingExpiry(now), createdAt: nowIso })
      return `Hapus ${command.type === 'debt' ? 'utang' : 'piutang'} #${item.id} ${item.person_name}?\nBalas: *konfirmasi hapus ${command.type === 'debt' ? 'utang' : 'piutang'} ${item.id}*`
    }
    if (command.name === 'konfirmasi hapus debt') {
      const pending = db.getPendingAction(sender.number, 'delete_debt'); if (!pending || pending.payload.id !== command.id || pending.payload.type !== command.type) return 'Konfirmasi tidak ditemukan atau sudah kedaluwarsa.'
      db.deletePendingAction(pending.id); return db.softDeleteDebt(command.id, command.type, sender.number, nowIso) ? '✅ Data berhasil dihapus secara aman.' : 'Data tidak dapat dihapus.'
    }
    if (command.name === 'buat target') {
      const parsed = parseGoalInput(command.value, maxAmount); if (!parsed) return 'Format target tidak valid. Contoh: buat target Dana Darurat 10jt.'
      const goal = db.createGoal({ ...parsed, createdBy: sender.number, now: nowIso })
      return `🎯 *Target berhasil dibuat*\n\n#${goal.id} ${goal.name}\nTarget: ${formatRupiah(goal.target_amount)}\nTerkumpul: ${formatRupiah(0)}\nProgress: 0%`
    }
    if (['target', 'daftar target'].includes(command.name)) return formatGoals(db)
    if (command.name === 'hubungkan target') {
      const account = db.resolveAccountName(command.account); if (!account) return 'Akun tidak ditemukan.'
      return db.linkGoalAccount(command.id, account, sender.number, nowIso) ? '✅ Target berhasil dihubungkan ke akun.' : 'Target tidak ditemukan atau bukan milik Anda.'
    }
    if (command.name === 'tambah target' || command.name === 'tambah tabungan') {
      const goal = command.name === 'tambah target' ? db.getGoal(command.id) : db.findGoal(command.goal)
      const amount = parseAmount(command.amount, maxAmount); const account = command.account ? db.resolveAccountName(command.account) : null
      if (!goal || !amount || (command.account && !account)) return 'Target, nominal, atau akun tidak valid.'
      try {
        const result = db.contributeGoal({ goalId: goal.id, amount, sourceAccount: account, sender, messageId: `${sender.messageId}:goal:${goal.id}`, now: nowIso, transactionDate: toJakartaIso(now, timezone) })
        const progress = Math.min(100, result.goal.current_amount / result.goal.target_amount * 100)
        if (result.justCompleted) db.markGoalCompletionNotified(goal.id)
        const balance = account && db.getFinancialAccount(account); const warning = config.accountBalanceWarningEnabled && balance?.current_balance < 0 ? `\n\n⚠️ Saldo ${balance.name} menjadi ${formatRupiah(balance.current_balance)}.` : ''
        return result.justCompleted ? `🎉 *TARGET TERCAPAI!*\n\n${goal.name}\nTarget: ${formatRupiah(goal.target_amount)}\nTerkumpul: ${formatRupiah(result.goal.current_amount)}${warning}` : `✅ Tabungan ditambahkan.\n${goal.name}: ${formatRupiah(result.goal.current_amount)} / ${formatRupiah(goal.target_amount)} (${formatPercentage(progress)})${warning}`
      } catch (error) { return `⚠️ ${error.message}` }
    }
    if (command.name === 'atur family budget') {
      const amount = parseAmount(command.amount, maxAmount); if (!amount) return 'Nominal budget tidak valid.'
      db.upsertFamilyBudget({ ...current, amount, createdBy: sender.number, now: nowIso }); const status = getFamilyBudgetStatus(db, now, timezone)
      return `✅ *Budget keluarga ditetapkan*\n\n${monthName(current.month)} ${current.year}\nBudget: ${formatRupiah(amount)}\nTerpakai: ${formatRupiah(status.spent)}\nSisa: ${formatRupiah(status.remaining)}\nPemakaian: ${formatPercentage(status.spent / amount * 100)}`
    }
    if (['budget', 'budget bulan ini', 'budget keluarga', 'budget hari ini', 'aman berapa hari ini'].includes(command.name)) {
      const status = getFamilyBudgetStatus(db, now, timezone)
      if (!status.budget) return 'Budget keluarga bulan ini belum diatur.\n\nGunakan: *atur budget bulanan 5jt*'
      if (['budget hari ini', 'aman berapa hari ini'].includes(command.name)) {
        if (status.remaining < 0) return `⚠️ Budget bulan ini sudah terlampaui ${formatRupiah(Math.abs(status.remaining))}.`
        return `💰 *BUDGET AMAN HARI INI*\n\nBudget bulan: ${formatRupiah(status.budget.amount)}\nTerpakai: ${formatRupiah(status.spent)}\nSisa: ${formatRupiah(status.remaining)}\nHari tersisa: ${status.remainingDays} hari\nBatas aman rata-rata: ${formatRupiah(status.safeDaily)}/hari`
      }
      return `💰 *BUDGET KELUARGA*\n\n${monthName(status.month)} ${status.year}\nBudget: ${formatRupiah(status.budget.amount)}\nTerpakai: ${formatRupiah(status.spent)}\nSisa: ${formatRupiah(status.remaining)}\nPemakaian: ${formatPercentage(status.spent / status.budget.amount * 100)}`
    }
    if (command.name === 'cari') {
      const parsed = parseSearch(command.query, { now, timezone, maxAmount }); if (!parsed.ok) return parsed.message
      const result = db.searchTransactions(parsed.filters, 10, 0)
      db.createPendingAction({ senderNumber: sender.number, actionType: 'search', payload: { filters: parsed.filters, label: parsed.label, offset: 10 }, expiresAt: pendingExpiry(now), createdAt: nowIso })
      return formatSearchResult(result, parsed.label, 0)
    }
    if (command.name === 'cari berikutnya') {
      const pending = db.getPendingAction(sender.number, 'search'); if (!pending) return 'Sesi pencarian tidak ditemukan atau sudah kedaluwarsa.'
      const offset = pending.payload.offset; const result = db.searchTransactions(pending.payload.filters, 10, offset)
      db.createPendingAction({ senderNumber: sender.number, actionType: 'search', payload: { ...pending.payload, offset: offset + 10 }, expiresAt: pendingExpiry(now), createdAt: nowIso })
      return formatSearchResult(result, pending.payload.label, offset)
    }
    if (command.name === 'rekap minggu ini' || command.name === 'rekap minggu lalu') return formatWeeklyReport(db, now, timezone, command.name.endsWith('lalu'))
    if (command.name === 'insight' || command.name === 'insight bulan ini') return formatInsights(db, now, timezone)
    if (command.name === 'proyeksi' || command.name === 'proyeksi bulan ini') return formatProjection(db, now, timezone, config.projectionMinDays ?? 5)
    if (command.name === 'status') return formatStatus(db, now, timezone, config.projectionMinDays ?? 5)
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
      const source = db.getTransactionSources(x.id).at(-1)
      const sourceText = source ? ({ manual: 'Chat manual', receipt: 'Foto struk', screenshot: 'Screenshot transaksi', voice: 'Voice note', bank_notification: 'Notifikasi bank', recurring: 'Transaksi rutin', subscription: 'Subscription', csv_import: 'Import statement', system: 'Sistem' })[source.source_type] : 'Data lama'
      return [`🧾 *Detail Transaksi #${x.id}*`, '', `Jenis: ${{ expense: 'Pengeluaran', income: 'Pemasukan', transfer: 'Transfer', adjustment: 'Penyesuaian', goal_transfer: 'Transfer Target' }[x.transaction_type]}`,
        `Keterangan: ${x.description}`, `Kategori: ${x.category}`, `Nominal: ${formatRupiah(x.amount)}`,
        x.transaction_type === 'transfer' ? `Akun: ${x.source_account} → ${x.destination_account}` : `Akun: ${x.account}`,
        `Pencatat: ${x.sender_name || 'Anggota keluarga'}`, `Tanggal: ${formatDateTime(x.transaction_date, timezone)}`,
        `Sumber: ${sourceText || source?.source_type}`, ...(x.merchant ? [`Merchant: ${x.merchant}`] : []), ...(source?.external_reference ? [`Referensi: ${source.external_reference}`] : []), `Dibuat: ${formatDateTime(x.created_at, timezone)}`].join('\n')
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
    if (command.name === 'rekap akun' || command.name === 'rekap akun bulan ini' || command.name === 'rekap akun periode') {
      const period = command.name === 'rekap akun periode' ? parsePeriodText(command.period, now, timezone) : current
      if (!period) return 'Periode tidak valid. Contoh: rekap akun Agustus 2026.'
      const range = getMonthRange(period.year, period.month); const rows = db.getAccountSummary(range.start, range.end)
      return `💳 *Pengeluaran Berdasarkan Akun*\n${monthName(period.month)} ${period.year}\n\n${rows.length ? rows.map((x) => `${x.account}: ${formatRupiah(x.total)}`).join('\n') : 'Belum ada pengeluaran.'}`
    }
    if (command.name === 'transfer') {
      const source = db.resolveAccountName(command.source) ?? normalizeAccount(command.source); const destination = db.resolveAccountName(command.destination) ?? normalizeAccount(command.destination); const amount = parseAmount(command.amount, maxAmount)
      if (!source || !destination || source === destination || !amount) return 'Format transfer tidak valid. Contoh: transfer bca ke gopay 200rb.'
      try {
        const result = db.insertTransaction({ messageId: sender.messageId, senderJid: sender.jid, senderNumber: sender.number, senderName: sender.name,
          description: `Transfer ${source} ke ${destination}`, amount, category: 'Transfer', transactionDate: toJakartaIso(now, timezone), rawMessage: text,
          createdAt: nowIso, transactionType: 'transfer', account: null, sourceAccount: source, destinationAccount: destination,
          sourceType: 'manual', sourceMessageId: sender.messageId, parserVersion: 'v5', qualityLevel: 'high' })
        const balance = db.getFinancialAccount(source)
        const warning = config.accountBalanceWarningEnabled && balance?.current_balance < 0 ? `\n\n⚠️ Saldo ${balance.name} menjadi ${formatRupiah(balance.current_balance)}.` : ''
        return result.inserted ? `✅ *Transfer berhasil dicatat*\n\nID: #${result.transaction.id}\n${source} → ${destination}\nNominal: ${formatRupiah(amount)}${warning}` : null
      } catch (error) { return `⚠️ ${error.message}` }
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
      if (command.field === 'akun') { value = db.resolveAccountName(command.value) ?? normalizeAccount(command.value); before = old.account; after = value }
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
      const accountMatch = command.value.match(/^(.*?)\s+via\s+(.+)$/u); const account = accountMatch ? (db.resolveAccountName(accountMatch[2]) ?? normalizeAccount(accountMatch[2])) : config.defaultAccount ?? 'Tidak Ditentukan'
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

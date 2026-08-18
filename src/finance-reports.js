import {
  currentMonth, formatDate, formatPercentage, formatRupiah, getMonthRange, jakartaParts, monthName, previousMonth,
} from './formatter.js'

function isoDay(date) { return date.toISOString().slice(0, 10) }
function dayStart(day) { return `${day}T00:00:00+07:00` }

export function getWeekRange(date = new Date(), timezone = 'Asia/Jakarta', offsetWeeks = 0) {
  const p = jakartaParts(date, timezone)
  const local = new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day)))
  const mondayOffset = (local.getUTCDay() + 6) % 7
  const startDate = new Date(local.getTime() - (mondayOffset + offsetWeeks * 7) * 86_400_000)
  const endDate = new Date(startDate.getTime() + 7 * 86_400_000)
  return { start: dayStart(isoDay(startDate)), end: dayStart(isoDay(endDate)), startDay: isoDay(startDate), endDay: isoDay(new Date(endDate.getTime() - 86_400_000)) }
}

export function getFamilyBudgetStatus(db, date = new Date(), timezone = 'Asia/Jakarta') {
  const p = jakartaParts(date, timezone); const year = Number(p.year); const month = Number(p.month); const day = Number(p.day)
  const budget = db.getFamilyBudget(year, month); const range = getMonthRange(year, month); const spent = db.getTotals(range.start, range.end).total
  const totalDays = new Date(Date.UTC(year, month, 0)).getUTCDate(); const remainingDays = totalDays - day + 1
  const remaining = budget ? budget.amount - spent : null
  return { budget, spent, remaining, remainingDays, safeDaily: budget ? Math.floor(Math.max(0, remaining) / remainingDays) : null, year, month, day, totalDays }
}

export function getProjection(db, date = new Date(), timezone = 'Asia/Jakarta', minimumDays = 5) {
  const status = getFamilyBudgetStatus(db, date, timezone)
  const average = Math.floor(status.spent / status.day)
  const projected = status.day < minimumDays ? null : Math.round(status.spent * status.totalDays / status.day)
  return { ...status, average, projected, overBudget: projected != null && status.budget ? projected - status.budget.amount : null, minimumDays }
}

export function formatWeeklyReport(db, date = new Date(), timezone = 'Asia/Jakarta', previous = false) {
  const range = getWeekRange(date, timezone, previous ? 1 : 0); const prior = getWeekRange(date, timezone, previous ? 2 : 1)
  const summary = db.getSummary(range.start, range.end); const previousSummary = db.getSummary(prior.start, prior.end)
  const difference = summary.total - previousSummary.total
  const comparison = previousSummary.total === 0
    ? 'Belum ada data minggu sebelumnya untuk dibandingkan.'
    : `Minggu lalu: ${formatRupiah(previousSummary.total)}\nMinggu ini: ${formatRupiah(summary.total)}\n${difference >= 0 ? '↑ Naik' : '↓ Turun'} ${formatRupiah(Math.abs(difference))}\n${formatPercentage(Math.abs(difference) / previousSummary.total * 100)}`
  return [`📊 *REKAP ${previous ? 'MINGGU LALU' : 'MINGGU INI'}*`, '', `${formatDate(range.start, timezone)}–${formatDate(range.endDay, timezone)}`,
    '', `Pengeluaran: ${formatRupiah(summary.total)}`, `Transaksi: ${summary.count}`, '', '*Kategori terbesar:*',
    ...(summary.categories.slice(0, 5).map((x) => `• ${x.category}: ${formatRupiah(x.total)}`)), '', '*Dibanding minggu sebelumnya:*', comparison].join('\n')
}

export function getInsights(db, date = new Date(), timezone = 'Asia/Jakarta') {
  const p = currentMonth(date, timezone); const range = getMonthRange(p.year, p.month); const previous = previousMonth(p.year, p.month); const previousRange = getMonthRange(previous.year, previous.month)
  const current = db.getFinancialSummary(range.start, range.end); const prior = db.getFinancialSummary(previousRange.start, previousRange.end)
  const days = Number(jakartaParts(date, timezone).day); const daily = db.getDailyExpenseTotals(range.start, range.end)
  const topCategory = current.expenseCategories[0]; const previousCategories = new Map(prior.expenseCategories.map((x) => [x.category, x.total]))
  const categoryChanges = current.expenseCategories.map((x) => ({ ...x, before: previousCategories.get(x.category) ?? 0 })).filter((x) => x.before > 0)
    .map((x) => ({ ...x, percent: (x.total - x.before) / x.before * 100 })).sort((a, b) => Math.abs(b.percent) - Math.abs(a.percent))
  return { period: p, current, averageDaily: Math.floor(current.expense / days), topCategory, topTransaction: current.topExpenses[0] ?? null,
    highestDay: daily[0] ?? null, categoryChange: categoryChanges[0] ?? null, projection: getProjection(db, date, timezone, 1) }
}

export function formatInsights(db, date = new Date(), timezone = 'Asia/Jakarta') {
  const i = getInsights(db, date, timezone); const lines = [`💡 *INSIGHT ${monthName(i.period.month).toLocaleUpperCase('id-ID')} ${i.period.year}*`, '',
    `1. Pengeluaran bulan ini: ${formatRupiah(i.current.expense)}`, `2. Pemasukan bulan ini: ${formatRupiah(i.current.income)}`,
    `3. Cashflow: ${formatRupiah(i.current.balance)}`, `4. Rata-rata pengeluaran harian: ${formatRupiah(i.averageDaily)}`]
  if (i.topCategory) lines.push(`5. Kategori terbesar: ${i.topCategory.category} — ${formatRupiah(i.topCategory.total)}`)
  if (i.highestDay) lines.push(`6. Hari pengeluaran terbesar: ${formatDate(i.highestDay.day, timezone)} — ${formatRupiah(i.highestDay.total)}`)
  if (i.topTransaction) lines.push(`7. Transaksi terbesar: ${i.topTransaction.description} — ${formatRupiah(i.topTransaction.amount)}`)
  if (i.categoryChange) lines.push(`8. ${i.categoryChange.category} ${i.categoryChange.percent >= 0 ? 'naik' : 'turun'} ${formatPercentage(Math.abs(i.categoryChange.percent))} dibanding bulan lalu.`)
  return lines.slice(0, 10).join('\n\n')
}

export function formatProjection(db, date, timezone, minimumDays) {
  const p = getProjection(db, date, timezone, minimumDays); const title = `📈 *PROYEKSI ${monthName(p.month).toLocaleUpperCase('id-ID')} ${p.year}*`
  if (p.projected == null) return `${title}\n\nData bulan ini masih terlalu sedikit untuk membuat proyeksi yang cukup berarti. Minimal ${minimumDays} hari.`
  const lines = [title, '', `Pengeluaran saat ini: ${formatRupiah(p.spent)}`, `Rata-rata per hari: ${formatRupiah(p.average)}`,
    `Estimasi akhir bulan: ${formatRupiah(p.projected)}`]
  if (p.budget) lines.push(`Budget: ${formatRupiah(p.budget.amount)}`, p.overBudget > 0 ? `⚠️ Berpotensi melebihi budget: ${formatRupiah(p.overBudget)}` : `Proyeksi masih di bawah budget: ${formatRupiah(Math.abs(p.overBudget))}`)
  lines.push('', 'Ini hanya estimasi berdasarkan pola pengeluaran sejauh ini.')
  return lines.join('\n')
}

export function formatStatus(db, date, timezone, minimumDays) {
  const p = getProjection(db, date, timezone, minimumDays); const range = getMonthRange(p.year, p.month); const finance = db.getFinancialSummary(range.start, range.end)
  const allAccounts = db.listFinancialAccounts(); const accounts = allAccounts.slice(0, 4); const allGoals = db.listGoals().filter((x) => x.status === 'active'); const goals = allGoals.slice(0, 2)
  const debts = db.listDebts('debt').reduce((sum, x) => sum + x.remaining_amount, 0); const receivables = db.listDebts('receivable').reduce((sum, x) => sum + x.remaining_amount, 0)
  const budget = p.budget ? `Budget: ${formatRupiah(p.budget.amount)}\nTerpakai: ${formatPercentage(p.spent / p.budget.amount * 100)}\nSisa: ${formatRupiah(p.remaining)}\nHari tersisa: ${p.remainingDays}\nBudget aman: ${formatRupiah(p.safeDaily)}/hari` : 'Belum ada budget keluarga bulan ini.'
  const projection = p.projected == null ? 'Data belum cukup.' : `Estimasi akhir bulan: ${formatRupiah(p.projected)}${p.overBudget > 0 ? `\n⚠️ Potensi over budget: ${formatRupiah(p.overBudget)}` : ''}`
  const accountText = accounts.length ? `${accounts.map((x) => `${x.name}: ${formatRupiah(x.current_balance)}${x.balance_initialized ? '' : ' (belum dikalibrasi)'}`).join('\n')}\nTotal: ${formatRupiah(allAccounts.reduce((sum, x) => sum + x.current_balance, 0))}${allAccounts.length > 4 ? '\nGunakan "akun" untuk melihat semua akun.' : ''}` : 'Belum ada akun.'
  const goalText = goals.length ? `${goals.map((x) => `${x.name}: ${formatRupiah(x.current_amount)} / ${formatRupiah(x.target_amount)} (${formatPercentage(Math.min(100, x.current_amount / x.target_amount * 100))})`).join('\n')}${allGoals.length > 2 ? '\nGunakan "target" untuk melihat semua target.' : ''}` : 'Belum ada target aktif.'
  return [`💰 *STATUS KEUANGAN KELUARGA*`, formatDate(date, timezone), '', `💵 *PEMASUKAN BULAN INI*\n${formatRupiah(finance.income)}`,
    `💸 *PENGELUARAN BULAN INI*\n${formatRupiah(finance.expense)}`, `💰 *CASHFLOW*\n${finance.balance >= 0 ? '+' : ''}${formatRupiah(finance.balance)}`,
    `🎯 *BUDGET*\n${budget}`, `📈 *PROYEKSI*\n${projection}`, `🏦 *SALDO*\n${accountText}`, `🎯 *TARGET*\n${goalText}`,
    `🤝 *UTANG*\n${formatRupiah(debts)}`, `💵 *PIUTANG*\n${formatRupiah(receivables)}`].join('\n\n────────────────\n\n').slice(0, 3900)
}

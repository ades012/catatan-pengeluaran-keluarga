import { cleanupOldBackups, createVerifiedBackup } from './backup.js'
import { cleanupExports } from './csv-export.js'
import { formatPercentage, formatRupiah, getMonthRange, jakartaParts, monthName, previousMonth } from './formatter.js'
import { formatWeeklyReport, getWeekRange } from './finance-reports.js'

function matchesTime(now, timezone, expected) {
  const p = jakartaParts(now, timezone)
  return `${p.hour}:${p.minute}` === expected
}

function hasReachedTime(now, timezone, expected) {
  const p = jakartaParts(now, timezone); const [hour, minute] = expected.split(':').map(Number)
  return Number(p.hour) * 60 + Number(p.minute) >= hour * 60 + minute
}

function isLastDay(now, timezone) {
  const p = jakartaParts(now, timezone)
  return Number(p.day) === new Date(Date.UTC(Number(p.year), Number(p.month), 0)).getUTCDate()
}

export function createMonthlyReport(db, year, month) {
  const range = getMonthRange(year, month); const summary = db.getFinancialSummary(range.start, range.end)
  const budgets = db.listBudgets(year, month)
  const safe = budgets.filter((x) => x.spent / x.amount < 0.8).length
  const near = budgets.filter((x) => x.spent / x.amount >= 0.8 && x.spent / x.amount < 1).length
  const exceeded = budgets.filter((x) => x.spent >= x.amount).length
  const previous = previousMonth(year, month); const previousRange = getMonthRange(previous.year, previous.month)
  const previousExpense = db.getFinancialSummary(previousRange.start, previousRange.end).expense
  const change = previousExpense ? (summary.expense - previousExpense) / previousExpense * 100 : null
  return [`📊 *Laporan Keuangan ${monthName(month)} ${year}*`, '', `Pemasukan: ${formatRupiah(summary.income)}`,
    `Pengeluaran: ${formatRupiah(summary.expense)}`, `Sisa: ${formatRupiah(summary.balance)}`, '', '*Kategori pengeluaran terbesar:*',
    ...(summary.expenseCategories.slice(0, 3).map((x, i) => `${i + 1}. ${x.category} — ${formatRupiah(x.total)}`)), '', '*Anggaran:*',
    `• Aman: ${safe} kategori`, `• Mendekati batas: ${near} kategori`, `• Melebihi batas: ${exceeded} kategori`, '',
    `Perbandingan bulan lalu: ${change == null ? 'belum dapat dihitung' : `pengeluaran ${change >= 0 ? 'naik' : 'turun'} ${formatPercentage(Math.abs(change))}`}`].join('\n')
}

/** Scheduler monolith; runOnce diekspor agar dapat diuji tanpa timer/internet. */
export function createScheduler({ db, config, logger, sendText, mediaStore = null, clock = () => new Date(), intervalMs = 60_000 }) {
  let timer = null; let running = false
  const reportAttempts = new Map()
  async function runOnce() {
    if (running) return; running = true
    const now = clock(); const p = jakartaParts(now, config.timezone); const period = { year: Number(p.year), month: Number(p.month) }
    try {
      cleanupExports(config.exportDir, now.getTime())
      db.cleanupPendingActions(now.toISOString())
      db.cleanupInbox?.(now.toISOString(), new Date(now.getTime() - (config.inboxRetentionDays ?? 30) * 86_400_000).toISOString())
      try { mediaStore?.cleanupOld(now.getTime()) } catch (error) { logger.warn({ errorName: error?.name }, 'Cleanup media gagal') }
      if (config.monthlyReportEnabled && hasReachedTime(now, config.timezone, config.monthlyReportTime) && isLastDay(now, config.timezone)) {
        const report = createMonthlyReport(db, period.year, period.month)
        for (const recipient of config.monthlyReportRecipients) {
          const attemptKey = `${period.year}-${period.month}:${recipient}`; const retry = reportAttempts.get(attemptKey)
          if (retry?.attempts >= 4 || retry?.nextAt > now.getTime()) continue
          if (!db.claimScheduledReport('monthly', period.year, period.month, recipient, now.toISOString())) continue
          try { await sendText(recipient, report); db.setScheduledReportStatus('monthly', period.year, period.month, recipient, 'sent', now.toISOString()); reportAttempts.delete(attemptKey) }
          catch (error) {
            const attempts = (retry?.attempts ?? 0) + 1
            if (attempts >= 4) db.setScheduledReportStatus('monthly', period.year, period.month, recipient, 'failed', now.toISOString())
            else { db.releaseFailedScheduledReport('monthly', period.year, period.month, recipient); reportAttempts.set(attemptKey, { attempts, nextAt: now.getTime() + [30_000, 60_000, 120_000][attempts - 1] }) }
            logger.error({ errorName: error?.name, attempt: attempts }, 'Pengiriman laporan bulanan gagal; retry dibatasi empat percobaan')
          }
        }
      }
      const weekday = new Date(Date.UTC(period.year, period.month - 1, Number(p.day))).getUTCDay()
      if (config.weeklyReportEnabled && weekday === config.weeklyReportDay && hasReachedTime(now, config.timezone, config.weeklyReportTime)) {
        const week = getWeekRange(now, config.timezone); const reportType = `weekly:${week.startDay}`
        for (const recipient of config.weeklyReportRecipients) {
          if (!db.claimScheduledReport(reportType, period.year, period.month, recipient, now.toISOString())) continue
          try { await sendText(recipient, formatWeeklyReport(db, now, config.timezone)); db.setScheduledReportStatus(reportType, period.year, period.month, recipient, 'sent', now.toISOString()) }
          catch (error) { db.setScheduledReportStatus(reportType, period.year, period.month, recipient, 'failed', now.toISOString()); logger.error({ errorName: error?.name }, 'Pengiriman laporan mingguan gagal; tidak diulang tanpa batas') }
        }
      }
      const tomorrow = new Date(now.getTime() + 86_400_000); const t = jakartaParts(tomorrow, config.timezone)
      const daysInTomorrowMonth = new Date(Date.UTC(Number(t.year), Number(t.month), 0)).getUTCDate()
      for (const bill of db.listRecurringBills(true).filter((item) => Math.min(item.due_day, daysInTomorrowMonth) === Number(t.day))) {
        for (const recipient of config.allowedNumbers) {
          if (!db.claimReminder(bill.id, Number(t.year), Number(t.month), recipient, now.toISOString())) continue
          try { await sendText(recipient, `🔔 *Pengingat Tagihan*\n\nBesok jatuh tempo:\n\n${bill.name}\nEstimasi: ${formatRupiah(bill.estimated_amount)}\nAkun: ${bill.account}\n\nBalas: *bayar tagihan ${bill.id}*`) }
          catch (error) { db.releaseReminder(bill.id, Number(t.year), Number(t.month), recipient); logger.error({ errorName: error?.name, recurringBillId: bill.id }, 'Pengingat tagihan gagal dikirim') }
        }
      }
      if (config.backupEnabled && matchesTime(now, config.timezone, config.backupTime)) {
        const key = `backup:${p.year}-${p.month}-${p.day}`
        if (db.claimScheduledReport(key, period.year, period.month, 'local', now.toISOString())) {
          try { await createVerifiedBackup({ db, backupDir: config.backupDir, now, timezone: config.timezone, type: 'automatic' }); cleanupOldBackups(config.backupDir, config.backupRetentionDays, now.getTime()); db.setScheduledReportStatus(key, period.year, period.month, 'local', 'sent', now.toISOString()) }
          catch (error) { db.releaseFailedScheduledReport(key, period.year, period.month, 'local'); logger.error({ errorName: error?.name }, 'Backup otomatis gagal') }
        }
      }
    } finally { running = false }
  }
  return {
    runOnce,
    start() { timer = globalThis.setInterval(() => void runOnce(), intervalMs); timer.unref?.(); void runOnce() },
    stop() { globalThis.clearInterval(timer); timer = null },
  }
}

import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { currentMonth, formatRupiah, getMonthRange, monthName } from './formatter.js'
import { getFamilyBudgetStatus, getProjection } from './finance-reports.js'

const CHART_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../node_modules/chart.js/dist/chart.umd.js')
const html = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])

export function timingSafeTextEqual(left, right) {
  const a = crypto.createHash('sha256').update(String(left)).digest(); const b = crypto.createHash('sha256').update(String(right)).digest()
  return crypto.timingSafeEqual(a, b)
}

function layout(title, body, scripts = '') {
  return `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${html(title)}</title>
  <style>:root{color-scheme:light dark;--bg:#f4f6f8;--card:#fff;--text:#18212b;--muted:#667085;--accent:#16794b}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px system-ui,sans-serif}nav{background:#12372a;color:#fff;padding:14px;display:flex;gap:14px;overflow:auto}nav a{color:#fff;text-decoration:none;white-space:nowrap}main{max-width:1180px;margin:auto;padding:18px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:14px}.card{background:var(--card);padding:16px;border-radius:12px;box-shadow:0 2px 9px #0001;overflow:auto}.value{font-size:1.45rem;font-weight:700}.muted{color:var(--muted)}table{width:100%;border-collapse:collapse}th,td{padding:9px;border-bottom:1px solid #ddd;text-align:left;white-space:nowrap}form{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px}input,select,button{padding:9px;border:1px solid #aaa;border-radius:7px}canvas{max-height:300px}@media(max-width:600px){main{padding:10px}th,td{font-size:12px;padding:6px}}</style></head><body>
  <nav><strong>Keuangan Keluarga</strong><a href="/">Overview</a><a href="/transactions">Transaksi</a><a href="/accounts">Akun</a><a href="/budgets">Budget</a><a href="/goals">Target</a><a href="/debts">Utang</a><a href="/subscriptions">Subscription</a><a href="/reports">Laporan</a></nav><main><h1>${html(title)}</h1>${body}</main>${scripts}</body></html>`
}

function send(response, status, body, type = 'text/html; charset=utf-8') { response.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY' }); response.end(body) }

function parseBasicAuth(header) {
  if (!header?.startsWith('Basic ')) return null
  try { const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8'); const split = decoded.indexOf(':'); return split < 0 ? null : { username: decoded.slice(0, split), password: decoded.slice(split + 1) } } catch { return null }
}

function queryTransactions(db, url, pageSize) {
  const page = Math.max(1, Number.parseInt(url.searchParams.get('page') || '1', 10) || 1); const clauses = ['deleted_at IS NULL']; const params = []
  const fields = [['category', 'category'], ['type', 'transaction_type'], ['account', 'account'], ['merchant', 'merchant'], ['member', 'sender_name']]
  for (const [parameter, column] of fields) { const value = url.searchParams.get(parameter)?.trim(); if (value) { clauses.push(`lower(COALESCE(${column},''))=lower(?)`); params.push(value) } }
  const month = url.searchParams.get('month'); if (/^\d{4}-\d{2}$/u.test(month || '')) { clauses.push('substr(transaction_date,1,7)=?'); params.push(month) }
  const search = url.searchParams.get('q')?.trim(); if (search) { clauses.push("(lower(description) LIKE lower(?) OR lower(COALESCE(merchant,'')) LIKE lower(?))"); params.push(`%${search}%`, `%${search}%`) }
  const tag = url.searchParams.get('tag')?.replace(/^#/u, '').trim(); if (tag) { clauses.push('lower(description) LIKE lower(?)'); params.push(`%#${tag}%`) }
  const where = clauses.join(' AND '); const total = db.raw.prepare(`SELECT COUNT(*) count FROM transactions WHERE ${where}`).get(...params).count
  const rows = db.raw.prepare(`SELECT * FROM transactions WHERE ${where} ORDER BY transaction_date DESC,id DESC LIMIT ? OFFSET ?`).all(...params, pageSize, (page - 1) * pageSize)
  return { rows, total, page, pages: Math.max(1, Math.ceil(total / pageSize)) }
}

/** HTTP dashboard read-only. Tidak mendaftarkan route mutation. */
export function createDashboardServer({ db, config, logger, clock = () => new Date() }) {
  const failures = new Map()
  const server = http.createServer((request, response) => {
    const started = Date.now(); const ip = request.socket.remoteAddress || 'unknown'; const now = Date.now(); const state = failures.get(ip)
    if (state?.blockedUntil > now) { send(response, 429, 'Terlalu banyak percobaan. Coba lagi nanti.', 'text/plain; charset=utf-8'); return }
    const auth = parseBasicAuth(request.headers.authorization)
    if (!auth || !timingSafeTextEqual(auth.username, config.dashboardUsername) || !timingSafeTextEqual(auth.password, config.dashboardPassword)) {
      const recent = state && now - state.first < 60_000 ? state : { count: 0, first: now }; recent.count += 1; if (recent.count >= 10) recent.blockedUntil = now + 60_000; failures.set(ip, recent)
      response.setHeader('www-authenticate', 'Basic realm="Keuangan Keluarga", charset="UTF-8"'); send(response, 401, 'Autentikasi diperlukan.', 'text/plain; charset=utf-8'); return
    }
    failures.delete(ip)
    if (!['GET', 'HEAD'].includes(request.method)) { send(response, 405, JSON.stringify({ error: 'read_only' }), 'application/json; charset=utf-8'); return }
    const url = new URL(request.url, 'http://localhost')
    try {
      if (url.pathname === '/dashboard/assets/chart.js') { if (!fs.existsSync(CHART_PATH)) return send(response, 404, ''); return send(response, 200, fs.readFileSync(CHART_PATH), 'text/javascript; charset=utf-8') }
      const period = currentMonth(clock(), config.timezone); const range = getMonthRange(period.year, period.month)
      if (url.pathname === '/dashboard/api/overview') {
        const overview = db.getDashboardOverview(range.start, range.end); const daily = db.getDailyExpenseTotals(range.start, range.end)
        const monthly = db.raw.prepare(`SELECT substr(transaction_date,1,7) period,
          SUM(CASE WHEN transaction_type='income' THEN amount ELSE 0 END) income,
          SUM(CASE WHEN transaction_type='expense' THEN amount ELSE 0 END) expense
          FROM transactions WHERE deleted_at IS NULL GROUP BY period ORDER BY period DESC LIMIT 6`).all().reverse()
        const merchants = db.raw.prepare(`SELECT COALESCE(NULLIF(merchant,''),description) merchant,SUM(amount) total FROM transactions
          WHERE deleted_at IS NULL AND transaction_type='expense' AND transaction_date>=? AND transaction_date<?
          GROUP BY COALESCE(NULLIF(merchant,''),description) ORDER BY total DESC LIMIT 10`).all(range.start, range.end)
        return send(response, 200, JSON.stringify({ categories: overview.expenseCategories, daily, monthly, merchants, income: overview.income, expense: overview.expense, accounts: db.listFinancialAccounts(), budget: db.getFamilyBudget(period.year, period.month) }), 'application/json; charset=utf-8')
      }
      if (url.pathname === '/') {
        const o = db.getDashboardOverview(range.start, range.end); const budget = getFamilyBudgetStatus(db, clock(), config.timezone); const projection = getProjection(db, clock(), config.timezone, config.projectionMinDays)
        const cards = [['Pemasukan', o.income], ['Pengeluaran', o.expense], ['Cashflow', o.balance], ['Total saldo akun', o.accountTotal], ['Utang', o.debt], ['Piutang', o.receivable], ['Budget tersisa', budget.budget ? budget.remaining : 0], ['Budget aman/hari', budget.safeDaily || 0], ['Proyeksi pengeluaran', projection.projected || 0], ['Subscription/bulan', 0]]
        const goals = db.listGoals().slice(0, 5)
        const body = `<p class="muted">${monthName(period.month)} ${period.year}</p><div class="grid">${cards.map(([label, value]) => `<section class="card"><div class="muted">${html(label)}</div><div class="value">${formatRupiah(value)}</div></section>`).join('')}</div><section class="card" style="margin-top:14px"><h3>Progress Target</h3>${goals.length ? goals.map((goal) => `<p>${html(goal.name)} — ${formatRupiah(goal.current_amount)} / ${formatRupiah(goal.target_amount)}</p>`).join('') : '<p>Belum ada target.</p>'}</section><div class="grid" style="margin-top:14px">${[['category','Pengeluaran per kategori'],['daily','Pengeluaran harian'],['cashflow','Pemasukan vs pengeluaran'],['accounts','Saldo akun'],['trend','Tren 6 bulan'],['budget','Budget vs aktual'],['merchants','Top merchant']].map(([id, label]) => `<section class="card"><h3>${label}</h3><canvas id="${id}"></canvas></section>`).join('')}<section class="card"><h3>Heatmap Bulanan</h3><div id="heatmap" style="display:grid;grid-template-columns:repeat(7,1fr);gap:5px"></div></section></div>`
        const scripts = `<script src="/dashboard/assets/chart.js"></script><script>fetch('/dashboard/api/overview').then(r=>r.json()).then(d=>{const chart=(id,type,labels,datasets)=>new Chart(document.querySelector('#'+id),{type,data:{labels,datasets}});const category=chart('category','doughnut',d.categories.map(x=>x.category),[{data:d.categories.map(x=>x.total)}]);category.canvas.onclick=e=>{const p=category.getElementsAtEventForMode(e,'nearest',{intersect:true},true)[0];if(p)location.href='/transactions?category='+encodeURIComponent(category.data.labels[p.index])};chart('daily','bar',d.daily.map(x=>x.day),[{label:'Pengeluaran',data:d.daily.map(x=>x.total)}]);chart('cashflow','bar',d.monthly.map(x=>x.period),[{label:'Pemasukan',data:d.monthly.map(x=>x.income)},{label:'Pengeluaran',data:d.monthly.map(x=>x.expense)}]);chart('accounts','bar',d.accounts.map(x=>x.name),[{label:'Saldo',data:d.accounts.map(x=>x.current_balance)}]);chart('trend','line',d.monthly.map(x=>x.period),[{label:'Pengeluaran',data:d.monthly.map(x=>x.expense)}]);chart('budget','bar',['Bulan ini'],[{label:'Budget',data:[d.budget?.amount||0]},{label:'Aktual',data:[d.expense]}]);const merchants=chart('merchants','bar',d.merchants.map(x=>x.merchant),[{label:'Pengeluaran',data:d.merchants.map(x=>x.total)}]);merchants.canvas.onclick=e=>{const p=merchants.getElementsAtEventForMode(e,'nearest',{intersect:true},true)[0];if(p)location.href='/transactions?merchant='+encodeURIComponent(merchants.data.labels[p.index])};const max=Math.max(1,...d.daily.map(x=>x.total));document.querySelector('#heatmap').innerHTML=d.daily.map(x=>'<a title="'+x.day+'" href="/transactions?month='+x.day.slice(0,7)+'" style="display:block;aspect-ratio:1;background:rgba(22,121,75,'+(0.15+0.85*x.total/max)+');border-radius:4px"></a>').join('')})</script>`
        return send(response, 200, layout('Keuangan Keluarga', body, scripts))
      }
      if (url.pathname === '/transactions') {
        const result = queryTransactions(db, url, config.dashboardPageSize); const body = `<form><input name="month" type="month" value="${html(url.searchParams.get('month') || '')}"><input name="type" placeholder="Jenis" value="${html(url.searchParams.get('type') || '')}"><input name="category" placeholder="Kategori" value="${html(url.searchParams.get('category') || '')}"><input name="account" placeholder="Akun" value="${html(url.searchParams.get('account') || '')}"><input name="merchant" placeholder="Merchant" value="${html(url.searchParams.get('merchant') || '')}"><input name="member" placeholder="Anggota" value="${html(url.searchParams.get('member') || '')}"><input name="tag" placeholder="Tag" value="${html(url.searchParams.get('tag') || '')}"><input name="q" placeholder="Cari" value="${html(url.searchParams.get('q') || '')}"><button>Cari</button></form><section class="card"><table><thead><tr><th>ID</th><th>Tanggal</th><th>Jenis</th><th>Keterangan</th><th>Kategori</th><th>Merchant</th><th>Akun</th><th>Nominal</th></tr></thead><tbody>${result.rows.map((row) => `<tr><td>${row.id}</td><td>${html(row.transaction_date.slice(0, 10))}</td><td>${html(row.transaction_type)}</td><td>${html(row.description)}</td><td>${html(row.category)}</td><td>${html(row.merchant || '-')}</td><td>${html(row.account || row.source_account || '-')}</td><td>${formatRupiah(row.amount)}</td></tr>`).join('')}</tbody></table><p>Halaman ${result.page} dari ${result.pages} (${result.total} data)</p></section>`
        return send(response, 200, layout('Transaksi', body))
      }
      const simple = {
        '/accounts': ['Saldo Akun', db.listFinancialAccounts(), (row) => `${row.name} — ${formatRupiah(row.current_balance)}`],
        '/budgets': ['Budget', db.listBudgets(period.year, period.month), (row) => `${row.category} — ${formatRupiah(row.spent)} / ${formatRupiah(row.amount)}`],
        '/goals': ['Target', db.listGoals(), (row) => `${row.name} — ${formatRupiah(row.current_amount)} / ${formatRupiah(row.target_amount)}`],
        '/debts': ['Utang & Piutang', [...db.listDebts('debt'), ...db.listDebts('receivable')], (row) => `${row.type}: ${row.person_name} — ${formatRupiah(row.remaining_amount)}`],
        '/subscriptions': ['Subscription', [], () => ''],
        '/reports': ['Laporan Bulanan', db.raw.prepare("SELECT substr(transaction_date,1,7) period,SUM(CASE WHEN transaction_type='income' THEN amount ELSE 0 END) income,SUM(CASE WHEN transaction_type='expense' THEN amount ELSE 0 END) expense FROM transactions WHERE deleted_at IS NULL GROUP BY period ORDER BY period DESC LIMIT 24").all(), (row) => `${row.period}: pemasukan ${formatRupiah(row.income)}, pengeluaran ${formatRupiah(row.expense)}`],
      }[url.pathname]
      if (simple) return send(response, 200, layout(simple[0], `<section class="card">${simple[1].length ? `<ul>${simple[1].map((row) => `<li>${html(simple[2](row))}</li>`).join('')}</ul>` : '<p>Belum ada data.</p>'}</section>`))
      return send(response, 404, 'Tidak ditemukan.', 'text/plain; charset=utf-8')
    } catch (error) { logger.error({ errorName: error?.name, route: request.url }, 'Dashboard request gagal'); return send(response, 500, 'Terjadi kesalahan.', 'text/plain; charset=utf-8') }
    finally { logger.debug({ route: request.url?.split('?')[0], durationMs: Date.now() - started }, 'Dashboard request selesai') }
  })
  return {
    start() { if (!config.dashboardEnabled) return Promise.resolve(false); return new Promise((resolve, reject) => { server.once('error', reject); server.listen(config.dashboardPort, config.dashboardBind, () => { server.off('error', reject); resolve(true) }) }) },
    stop() { return new Promise((resolve) => { if (!server.listening) return resolve(); server.close(() => resolve()); server.closeAllConnections() }) },
    address() { return server.address() },
  }
}

export { queryTransactions as queryDashboardTransactions }

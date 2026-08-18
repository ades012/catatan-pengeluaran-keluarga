import { categorizeExpense } from './categorizer.js'
import { categorizeIncome } from './income-categorizer.js'
import { parseExpense } from './expense-parser.js'
import { capitalizeDescription, currentMonth, formatDate, formatDateTime, formatRupiah, getDayRange, getMonthRange } from './formatter.js'
import { canonicalizeIndonesianNumber } from './config.js'
import { maskPhone } from './logger.js'
import { normalizeAccount, parseAccountSuffix } from './accounts.js'
import { parseTransactionDate } from './transaction-date.js'
import { downloadContentFromMessage } from '@whiskeysockets/baileys'

function extractText(message) {
  if (typeof message?.conversation === 'string') return message.conversation
  if (typeof message?.extendedTextMessage?.text === 'string') return message.extendedTextMessage.text
  return null
}

async function senderNumberFromMessage(socket, message) {
  const candidates = [message.key?.remoteJidAlt, message.key?.participantAlt, message.key?.remoteJid]
  for (const jid of candidates) {
    if (typeof jid !== 'string' || !jid.endsWith('@s.whatsapp.net')) continue
    const number = canonicalizeIndonesianNumber(jid.split('@')[0].split(':')[0])
    if (number) return { number, jid }
  }
  const remoteJid = message.key?.remoteJid
  if (typeof remoteJid === 'string' && remoteJid.endsWith('@lid')) {
    const pnJid = await socket.signalRepository?.lidMapping?.getPNForLID(remoteJid)
    const number = canonicalizeIndonesianNumber(pnJid?.split('@')[0].split(':')[0])
    if (number) return { number, jid: pnJid }
  }
  return null
}

function isPrivateUserJid(jid) {
  return typeof jid === 'string' && (jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid'))
}

function numericTimestamp(value) {
  if (typeof value === 'number') return value
  if (typeof value === 'bigint') return Number(value)
  if (value && typeof value.toNumber === 'function') return value.toNumber()
  return Number(value)
}

async function downloadMedia(node, type, maximum) {
  const declaredSize = numericTimestamp(node?.fileLength)
  if (Number.isFinite(declaredSize) && declaredSize > maximum) throw new Error('MEDIA_TOO_LARGE')
  const chunks = []; let size = 0
  for await (const chunk of await downloadContentFromMessage(node, type)) {
    size += chunk.length; if (size > maximum) throw new Error('MEDIA_TOO_LARGE'); chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

/** Menangani satu pesan WhatsApp yang sudah diterima dari event notify. */
export function createMessageHandler({ db, config, logger, handleCommand, multimodal = null, startedAt = Date.now() }) {
  const seenMessageIds = new Set()

  return async function handleMessage(socket, message) {
    const remoteJid = message.key?.remoteJid
    if (!isPrivateUserJid(remoteJid) || message.key?.fromMe) return
    const timestamp = numericTimestamp(message.messageTimestamp)
    if (!Number.isFinite(timestamp) || timestamp * 1000 < startedAt - 5 * 60_000) return

    if (!message.key?.id || seenMessageIds.has(message.key.id)) return
    seenMessageIds.add(message.key.id)
    if (seenMessageIds.size > 5_000) seenMessageIds.delete(seenMessageIds.values().next().value)
    const sender = await senderNumberFromMessage(socket, message)
    if (!sender) return
    if (!config.allowedNumbers.has(sender.number)) {
      logger.warn({ sender: maskPhone(sender.number) }, 'Pesan dari nomor yang tidak diizinkan diabaikan')
      return
    }
    const senderName = config.familyNames.get(sender.number) || message.pushName?.trim() || 'Anggota keluarga'
    const identity = { number: sender.number, jid: sender.jid, name: senderName, messageId: message.key.id }
    const reply = async (body) => socket.sendMessage(remoteJid, { text: body }, { quoted: message })
    const image = message.message?.imageMessage
    const audio = message.message?.audioMessage
    if (multimodal && (image || audio)) {
      const type = image ? 'image' : 'audio'
      try {
        const node = image || audio; const maximum = image ? config.maxImageSizeBytes : config.maxAudioSizeBytes
        const buffer = await downloadMedia(node, type, maximum)
        const result = image
          ? await multimodal.processImage(buffer, node.mimetype, identity, message.key.id)
          : await multimodal.processVoice(buffer, node.mimetype, identity, message.key.id)
        await reply(result.text)
      } catch (error) {
        const body = error.code === 'QUEUE_FULL' ? '⚠️ Sistem sedang memproses terlalu banyak media.\n\nCoba lagi beberapa saat lagi.'
          : error.message === 'MEDIA_TOO_LARGE' ? `❌ Ukuran ${image ? 'gambar' : 'audio'} melewati batas yang diizinkan.`
            : image ? '❌ Foto belum berhasil dibaca.\n\nKamu bisa tetap mencatat manual, contoh:\n\nbelanja 187500'
              : '❌ Voice note belum berhasil ditranskripsikan.\n\nCoba kirim ulang atau tulis transaksi dalam bentuk chat.'
        logger.warn({ errorName: error?.name, mediaType: type }, 'Media gagal diproses'); await reply(body)
      }
      return
    }

    const text = extractText(message.message)?.trim()
    if (!text) return

    const commandReply = await handleCommand(text, identity)
    if (commandReply !== null) {
      if (typeof commandReply === 'string') await reply(commandReply)
      else if (commandReply.document) {
        try {
          await socket.sendMessage(remoteJid, { document: { url: commandReply.document.filePath }, mimetype: 'text/csv', fileName: commandReply.document.filename, caption: commandReply.document.caption }, { quoted: message })
        } finally { try { commandReply.cleanup?.() } catch (error) { logger.warn({ errorName: error?.name }, 'File export tidak dapat langsung dibersihkan') } }
      }
      logger.info({ sender: maskPhone(sender.number), command: text.split(/\s+/u)[0].toLocaleLowerCase('id-ID') }, 'Perintah berhasil diproses')
      return
    }

    const statement = multimodal?.processStatement(text, identity, message.key.id)
    if (statement) { await reply(statement.text); return }
    const notification = multimodal?.processNotification(text, identity, message.key.id)
    if (notification) { await reply(notification.text); return }

    const incomeMatch = text.match(/^pemasukan\s+(.+)$/iu)
    const transactionType = incomeMatch ? 'income' : 'expense'
    const transactionText = incomeMatch?.[1] ?? text
    const accountResult = parseAccountSuffix(transactionText, config.defaultAccount, (value) => db.resolveAccountName(value) ?? normalizeAccount(value))
    if (!accountResult.ok) { await reply(`⚠️ ${accountResult.message}`); return }
    const dateResult = parseTransactionDate(accountResult.text, { now: new Date(), timezone: config.timezone, limitDays: config.backdateLimitDays })
    if (!dateResult.ok) { await reply(`⚠️ ${dateResult.message}`); return }
    const parsed = parseExpense(dateResult.text, { maxAmount: config.maxExpenseAmount })
    if (!parsed.ok) {
      logger.info({ sender: maskPhone(sender.number), reason: parsed.code, transactionType }, 'Pesan bukan transaksi yang valid')
      await reply(`⚠️ ${parsed.message}\n\nKetik *bantuan* untuk melihat contoh.`)
      return
    }

    const transactionDate = dateResult.date
    let result
    try {
      result = db.insertTransaction({
      messageId: message.key.id,
      senderJid: sender.jid,
      senderNumber: sender.number,
      senderName,
      description: capitalizeDescription(parsed.description),
      amount: parsed.amount,
      category: transactionType === 'income' ? categorizeIncome(parsed.description) : categorizeExpense(parsed.description),
      transactionDate,
      rawMessage: text,
      createdAt: new Date().toISOString(),
      transactionType,
      account: accountResult.account,
      sourceType: 'manual',
      sourceMessageId: message.key.id,
      parserVersion: 'v5',
      qualityLevel: 'high',
      })
    } catch (error) {
      logger.warn({ sender: maskPhone(sender.number), errorName: error?.name }, 'Transaksi ditolak oleh validasi keuangan')
      await reply(`⚠️ ${error.message}`)
      return
    }
    if (!result.inserted) {
      logger.info({ sender: maskPhone(sender.number), messageId: message.key.id }, 'Pesan duplikat diabaikan')
      return
    }

    const month = currentMonth(new Date(), config.timezone)
    const monthRange = getMonthRange(month.year, month.month)
    const saved = result.transaction
    const dateLines = dateResult.explicit
      ? `Tanggal transaksi: ${formatDate(saved.transaction_date, config.timezone)}\r\nDicatat pada: ${formatDateTime(saved.created_at, config.timezone)}${dateResult.note ? `\r\nCatatan: ${dateResult.note}` : ''}`
      : `Tanggal: ${formatDateTime(saved.transaction_date, config.timezone)}`
    let confirmation
    if (transactionType === 'income') {
      const finance = db.getFinancialSummary(monthRange.start, monthRange.end)
      confirmation = `✅ *Pemasukan berhasil dicatat*

ID: #${saved.id}
Keterangan: ${saved.description}
Nominal: ${formatRupiah(saved.amount)}
Dicatat oleh: ${senderName}
${dateLines}

Total pemasukan bulan ini: ${formatRupiah(finance.income)}
Total pengeluaran bulan ini: ${formatRupiah(finance.expense)}
Sisa bulan ini: ${formatRupiah(finance.balance)}`
    } else {
      const dayRange = getDayRange(new Date(), config.timezone)
      const daily = db.getTotals(dayRange.start, dayRange.end)
      const monthly = db.getTotals(monthRange.start, monthRange.end)
      confirmation = `✅ *Pengeluaran berhasil dicatat*

ID: #${saved.id}
Keterangan: ${saved.description}
Kategori: ${saved.category}
Nominal: ${formatRupiah(saved.amount)}
Dibayar melalui: ${saved.account}
Dicatat oleh: ${senderName}
${dateLines}

Total hari ini: ${formatRupiah(daily.total)}
Total bulan ini: ${formatRupiah(monthly.total)}`
    }

    let budgetAlerts = []
    let alertPeriod = null
    if (transactionType === 'expense') {
      alertPeriod = currentMonth(new Date(saved.transaction_date), config.timezone)
      budgetAlerts = db.claimBudgetAlerts(alertPeriod.year, alertPeriod.month, saved.category, new Date().toISOString())
      if (budgetAlerts.length) confirmation += budgetAlerts.map((alert) => `\n\n⚠️ *Anggaran ${saved.category} sudah terpakai ${Math.floor(alert.percentage)}%*\n\nTerpakai: ${formatRupiah(alert.spent)}\nAnggaran: ${formatRupiah(alert.budget)}\nSisa: ${formatRupiah(alert.budget - alert.spent)}`).join('')
    }
    const balanceAccount = saved.account && db.getFinancialAccount(saved.account)
    if (config.accountBalanceWarningEnabled && balanceAccount?.current_balance < 0) {
      confirmation += `\n\n⚠️ Saldo ${balanceAccount.name} menjadi ${formatRupiah(balanceAccount.current_balance)}.\nJika saldo aktual berbeda, gunakan:\n*set saldo ${balanceAccount.name} <nominal>*`
    }
    try {
      await reply(confirmation)
    } catch (error) {
      for (const alert of budgetAlerts) db.releaseBudgetAlert(alertPeriod.year, alertPeriod.month, saved.category, alert.threshold)
      logger.error({ err: error, transactionId: saved.id, sender: maskPhone(sender.number) }, 'Transaksi tersimpan tetapi balasan gagal dikirim')
      return
    }
    logger.info({ transactionId: saved.id, sender: maskPhone(sender.number), category: saved.category, transactionType }, 'Transaksi berhasil diproses')
  }
}

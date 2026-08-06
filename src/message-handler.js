import { categorizeExpense } from './categorizer.js'
import { parseExpense } from './expense-parser.js'
import { capitalizeDescription, currentMonth, formatDateTime, formatRupiah, getDayRange, getMonthRange, toJakartaIso } from './formatter.js'
import { canonicalizeIndonesianNumber } from './config.js'
import { maskPhone } from './logger.js'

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

/** Menangani satu pesan WhatsApp yang sudah diterima dari event notify. */
export function createMessageHandler({ db, config, logger, handleCommand, startedAt = Date.now() }) {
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
    const text = extractText(message.message)?.trim()
    if (!text) return

    const senderName = config.familyNames.get(sender.number) || message.pushName?.trim() || 'Anggota keluarga'
    const identity = { number: sender.number, jid: sender.jid, name: senderName }
    const reply = async (body) => socket.sendMessage(remoteJid, { text: body }, { quoted: message })

    const commandReply = await handleCommand(text, identity)
    if (commandReply !== null) {
      await reply(commandReply)
      logger.info({ sender: maskPhone(sender.number), command: text.split(/\s+/u)[0].toLocaleLowerCase('id-ID') }, 'Perintah berhasil diproses')
      return
    }

    const parsed = parseExpense(text, { maxAmount: config.maxExpenseAmount })
    if (!parsed.ok) {
      logger.info({ sender: maskPhone(sender.number), reason: parsed.code }, 'Pesan bukan transaksi yang valid')
      await reply(`⚠️ ${parsed.message}\n\nKetik *bantuan* untuk melihat contoh.`)
      return
    }

    const transactionDate = toJakartaIso(new Date(), config.timezone)
    const result = db.insertTransaction({
      messageId: message.key.id,
      senderJid: sender.jid,
      senderNumber: sender.number,
      senderName,
      description: capitalizeDescription(parsed.description),
      amount: parsed.amount,
      category: categorizeExpense(parsed.description),
      transactionDate,
      rawMessage: text,
      createdAt: new Date().toISOString(),
    })
    if (!result.inserted) {
      logger.info({ sender: maskPhone(sender.number), messageId: message.key.id }, 'Pesan duplikat diabaikan')
      return
    }

    const dayRange = getDayRange(new Date(), config.timezone)
    const month = currentMonth(new Date(), config.timezone)
    const monthRange = getMonthRange(month.year, month.month)
    const daily = db.getTotals(dayRange.start, dayRange.end)
    const monthly = db.getTotals(monthRange.start, monthRange.end)
    const saved = result.transaction
    const confirmation = `✅ *Pengeluaran berhasil dicatat*

ID: #${saved.id}
Keterangan: ${saved.description}
Kategori: ${saved.category}
Nominal: ${formatRupiah(saved.amount)}
Dicatat oleh: ${senderName}
Tanggal: ${formatDateTime(saved.transaction_date, config.timezone)}

Total hari ini: ${formatRupiah(daily.total)}
Total bulan ini: ${formatRupiah(monthly.total)}`

    try {
      await reply(confirmation)
    } catch (error) {
      logger.error({ err: error, transactionId: saved.id, sender: maskPhone(sender.number) }, 'Transaksi tersimpan tetapi balasan gagal dikirim')
      return
    }
    logger.info({ transactionId: saved.id, sender: maskPhone(sender.number), category: saved.category }, 'Pengeluaran berhasil diproses')
  }
}

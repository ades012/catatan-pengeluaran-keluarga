import { formatDate, formatRupiah, toJakartaIso } from './formatter.js'
import { classifyImageText, parseReceipt } from './receipt-parser.js'
import { parseFinancialNotification } from './notification-parser.js'
import { parseTranscript } from './transcript-parser.js'
import { parseStatementText } from './statement-parser.js'
import { detectDuplicate } from './duplicate-detector.js'

function sourceLabel(type) {
  return ({ receipt: 'Foto Struk', screenshot: 'Screenshot Transaksi', voice: 'Voice Note', bank_notification: 'Notifikasi Bank', csv_import: 'Import Statement' })[type] ?? type
}

function preview(inbox) {
  const data = inbox.extractedData
  if (data.classificationUnknown) return `🖼️ *GAMBAR PERLU DIKLASIFIKASIKAN*\n\nSaya berhasil membaca gambar, tetapi belum yakin ini struk atau transaksi.\n\nInbox #${inbox.id}\nGunakan: *proses sebagai struk*\natau: *proses sebagai transaksi*\n\nRaw gambar tidak disimpan permanen ketika arsip media dinonaktifkan.`
  if (data.itemsToImport) return `📄 *${data.itemsToImport.length} TRANSAKSI TERDETEKSI*\n\n${data.itemsToImport.map((item, index) => `${index + 1}. ${item.description}\n   ${item.transactionType === 'income' ? '+' : '-'}${formatRupiah(item.amount)}`).join('\n\n')}\n\nBalas: *konfirmasi import* atau *batal*`
  const duplicate = data.possibleDuplicateId ? `\n\n⚠️ Kemungkinan duplikat transaksi #${data.possibleDuplicateId}.\nBalas *tetap simpan* untuk menyimpan, atau *batal*.` : ''
  const candidates = data.totalCandidates?.length > 1 ? `\n\n⚠️ Beberapa kemungkinan total:\n${data.totalCandidates.map((amount, index) => `${index + 1}. ${formatRupiah(amount)}`).join('\n')}\n\nBalas: *pilih 1*` : ''
  return `${data.icon || '📥'} *${sourceLabel(inbox.source_type).toLocaleUpperCase('id-ID')} TERDETEKSI*\n\n${data.merchant ? `Merchant: ${data.merchant}\n` : ''}Jenis: ${data.transactionType === 'income' ? 'Pemasukan' : data.transactionType === 'transfer' ? 'Transfer' : 'Pengeluaran'}\nKeterangan: ${data.description || 'Belum jelas'}\nNominal: ${data.amount ? formatRupiah(data.amount) : 'Belum jelas'}\nKategori: ${data.category || 'Belum ditentukan'}\nAkun: ${data.account || 'Belum ditentukan'}\nTanggal: ${data.transactionDate ? formatDate(data.transactionDate) : 'Belum jelas'}\nKeyakinan pembacaan: ${{ high: 'Tinggi', medium: 'Sedang', low: 'Rendah' }[data.qualityLevel] || 'Rendah'}${candidates}${duplicate}\n\nInbox #${inbox.id}\nBalas: *simpan*, *akun bca*, *kategori makanan*, *ubah nominal 185rb*, atau *batal*`
}

export function createMultimodalProcessor({ db, config, logger, ocrProvider, sttProvider, mediaStore, queue, clock = () => new Date() }) {
  function createInbox(identity, sourceType, sourceMessageId, sourceHash, mediaType, data, archiveRelativePath = null) {
    const now = clock(); const duplicate = detectDuplicate(db, { ...data, sourceMessageId, sourceHash, senderNumber: identity.number }, { windowMinutes: config.duplicateWindowMinutes })
    const pendingDuplicate = db.findPendingInboxDuplicate(identity.number, sourceMessageId, sourceHash)
    if (pendingDuplicate) return { inboxDuplicate: pendingDuplicate, text: `⚠️ Data ini sudah ada di inbox #${pendingDuplicate.id} dan masih menunggu review.` }
    if (duplicate.level === 'exact') return { exactDuplicate: duplicate.transaction, text: `⚠️ Data ini sepertinya sudah pernah diproses.\n\nTransaksi: #${duplicate.transaction.id}\n${duplicate.transaction.description}\n${formatRupiah(duplicate.transaction.amount)}\n${formatDate(duplicate.transaction.transaction_date)}` }
    if (duplicate.level === 'possible') data.possibleDuplicateId = duplicate.transaction.id
    const inbox = db.createInbox({ senderNumber: identity.number, sourceType, sourceMessageId, extractedData: data, sourceHash, mediaType,
      archiveRelativePath, expiresAt: new Date(now.getTime() + config.inboxRetentionDays * 86_400_000).toISOString(), createdAt: now.toISOString() })
    logger.info({ sourceType, inboxId: inbox.id, qualityLevel: data.qualityLevel }, 'Inbox transaksi dibuat')
    return { inbox, text: preview(inbox) }
  }

  async function processImage(buffer, mime, identity, messageId) {
    return queue.add(async () => {
      const started = Date.now(); const temp = mediaStore.temporary(buffer, mime, 'image')
      try {
        if (!config.ocrEnabled) throw new Error('OCR_DISABLED')
        const text = await ocrProvider.extractText(temp.path)
        const kind = classifyImageText(text)
        const receiptCandidate = parseReceipt(text)
        const notificationCandidate = parseFinancialNotification(text, { maxAmount: config.maxExpenseAmount })
        const normalizedReceipt = { ...receiptCandidate, description: receiptCandidate.merchant || 'Belanja dari struk', amount: receiptCandidate.total,
          transactionType: 'expense', transactionDate: receiptCandidate.date ? `${receiptCandidate.date}T12:00:00+07:00` : toJakartaIso(clock(), config.timezone), icon: '🧾' }
        const normalizedNotification = { ...notificationCandidate, externalReference: notificationCandidate.reference,
          transactionDate: notificationCandidate.date || toJakartaIso(clock(), config.timezone), icon: '📱' }
        let data
        if (kind === 'receipt') {
          data = normalizedReceipt
        } else if (kind === 'screenshot') {
          data = normalizedNotification
        } else {
          data = { description: 'Gambar belum terklasifikasi', amount: null, category: 'Lain-lain', transactionType: 'expense',
            transactionDate: toJakartaIso(clock(), config.timezone), qualityLevel: 'low', classificationUnknown: true, icon: '🖼️',
            classificationCandidates: { struk: normalizedReceipt, transaksi: normalizedNotification } }
        }
        const archived = mediaStore.archive(temp)
        logger.info({ durationMs: Date.now() - started, imageKind: kind }, 'OCR media selesai')
        return createInbox(identity, kind === 'receipt' ? 'receipt' : 'screenshot', messageId, temp.hash, temp.mime, data, archived?.relativePath)
      } catch (error) {
        logger.warn({ durationMs: Date.now() - started, errorName: error?.name }, 'Pemrosesan OCR gagal')
        throw error
      } finally { temp.cleanup() }
    })
  }

  async function processVoice(buffer, mime, identity, messageId) {
    return queue.add(async () => {
      const started = Date.now(); const temp = mediaStore.temporary(buffer, mime, 'audio')
      try {
        if (!config.sttEnabled || !sttProvider.ready?.()) throw new Error('STT_MODEL_MISSING')
        const transcript = await sttProvider.transcribe(temp.path); const data = parseTranscript(transcript, { maxAmount: config.maxExpenseAmount })
        data.transactionDate = toJakartaIso(clock(), config.timezone); data.transcriptAvailable = true; data.icon = '🎙️'
        const archived = mediaStore.archive(temp)
        logger.info({ durationMs: Date.now() - started, transcriptValid: data.ok }, 'STT media selesai')
        return createInbox(identity, 'voice', messageId, temp.hash, temp.mime, data, archived?.relativePath)
      } catch (error) { logger.warn({ durationMs: Date.now() - started, errorName: error?.name }, 'Pemrosesan STT gagal'); throw error }
      finally { temp.cleanup() }
    })
  }

  function processNotification(text, identity, messageId) {
    const data = parseFinancialNotification(text, { maxAmount: config.maxExpenseAmount })
    if (!data.detected) return null
    data.externalReference = data.reference
    data.transactionDate = data.date || toJakartaIso(clock(), config.timezone); data.icon = '🏦'
    return createInbox(identity, 'bank_notification', messageId, null, null, data)
  }

  function processStatement(text, identity, messageId) {
    const items = parseStatementText(text, { year: clock().getFullYear(), maxAmount: config.maxExpenseAmount })
    if (items.length < 2) return null
    const data = { itemsToImport: items, description: `${items.length} transaksi statement`, amount: items.reduce((sum, item) => sum + item.amount, 0), qualityLevel: 'medium' }
    return createInbox(identity, 'csv_import', messageId, null, null, data)
  }

  return { processImage, processVoice, processNotification, processStatement, preview }
}

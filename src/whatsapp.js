import pino from 'pino'
import qrcode from 'qrcode-terminal'
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys'

const RECONNECT_DELAYS_MS = [30_000, 60_000, 120_000, 300_000, 600_000]

function disconnectStatus(error) {
  return error?.output?.statusCode ?? error?.data?.statusCode ?? error?.statusCode
}

function safePrimitive(value) {
  if (typeof value === 'string') {
    return value.replace(/(?<!\d)(?:\+?62|0)8\d{7,12}(?!\d)/gu, '[NOMOR DISEMBUNYIKAN]')
  }
  return ['number', 'boolean'].includes(typeof value) ? value : undefined
}

function selectSafeFields(value) {
  if (!value || typeof value !== 'object') return undefined
  const safe = {}
  for (const key of ['statusCode', 'reason', 'location', 'error', 'message']) {
    const selected = safePrimitive(value[key])
    if (selected !== undefined) safe[key] = selected
  }
  return Object.keys(safe).length > 0 ? safe : undefined
}

/** Ringkasan disconnect untuk log tanpa credential, key, atau auth state. */
export function summarizeLastDisconnect(lastDisconnect) {
  const error = lastDisconnect?.error
  return {
    date: lastDisconnect?.date instanceof Date ? lastDisconnect.date.toISOString() : undefined,
    statusCode: disconnectStatus(error),
    errorName: safePrimitive(error?.name),
    errorMessage: safePrimitive(error?.message)?.slice(0, 500),
    output: selectSafeFields(error?.output),
    payload: selectSafeFields(error?.output?.payload),
    data: selectSafeFields(error?.data),
  }
}

function safeErrorMessage(error) {
  return safePrimitive(error?.message)?.slice(0, 500)
}

/** Backoff reconnect: 30 detik, 1 menit, 2 menit, 5 menit, lalu maksimal 10 menit. */
export function reconnectDelayForAttempt(attempt) {
  const index = Math.max(0, Math.min(Number(attempt) - 1, RECONNECT_DELAYS_MS.length - 1))
  return RECONNECT_DELAYS_MS[index]
}

/** Mengelola socket Baileys rc14, auth persisten, pairing eksklusif, dan reconnect. */
export function createWhatsAppClient({ authDir, pairingMode = 'qr', pairingPhoneNumber = null, logger, onMessage }) {
  let socket = null
  let status = 'disconnected'
  let stopping = false
  let reconnectTimer = null
  let reconnectAttempts = 0
  let generation = 0
  let credsSaveQueue = Promise.resolve()
  let protocolVersionResolved = false
  let protocolVersion

  function scheduleReconnect() {
    if (stopping) return
    reconnectAttempts += 1
    const delay = reconnectDelayForAttempt(reconnectAttempts)
    clearTimeout(reconnectTimer)
    logger.warn({ reconnectInMs: delay, reconnectAttempt: reconnectAttempts }, 'Menjadwalkan reconnect WhatsApp')
    reconnectTimer = setTimeout(async () => {
      try {
        await connect()
      } catch (error) {
        logger.error({
          errorName: error?.name,
          errorMessage: safeErrorMessage(error),
          reconnectAttempt: reconnectAttempts,
        }, 'Reconnect WhatsApp gagal')
        scheduleReconnect()
      }
    }, delay)
  }

  async function resolveProtocolVersion() {
    if (protocolVersionResolved) return protocolVersion
    protocolVersionResolved = true
    try {
      const latest = await Promise.race([
        fetchLatestBaileysVersion(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout pemeriksaan versi Baileys')), 10_000)),
      ])
      protocolVersion = latest.version
      logger.info({ baileysVersion: protocolVersion.join('.'), isLatest: latest.isLatest }, 'Versi protokol WhatsApp diperiksa')
    } catch (error) {
      logger.warn({ errorName: error?.name, errorMessage: safeErrorMessage(error) }, 'Menggunakan versi protokol bawaan Baileys rc14')
    }
    return protocolVersion
  }

  function queueCredentialsSave(saveCreds) {
    credsSaveQueue = credsSaveQueue
      .then(() => saveCreds())
      .catch((error) => {
        logger.error({ errorName: error?.name, errorMessage: safeErrorMessage(error) }, 'Gagal menyimpan perubahan credential WhatsApp')
      })
  }

  async function connect() {
    if (stopping) return
    const currentGeneration = ++generation
    status = 'connecting'
    const { state, saveCreds } = await useMultiFileAuthState(authDir)
    const version = await resolveProtocolVersion()
    const baileysLogger = pino({ level: 'silent' })
    let pairingCodeRequested = false

    const nextSocket = makeWASocket({
      ...(version ? { version } : {}),
      // Browser identity sengaja tidak dioverride: rc14 memakai default resminya.
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, baileysLogger),
      },
      logger: baileysLogger,
      printQRInTerminal: false,
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldIgnoreJid: (jid) => typeof jid === 'string' && (jid === 'status@broadcast' || jid.endsWith('@broadcast') || jid.endsWith('@newsletter')),
    })
    socket = nextSocket

    nextSocket.ev.on('creds.update', () => queueCredentialsSave(saveCreds))

    nextSocket.ev.on('messages.upsert', async (upsert) => {
      if (stopping || currentGeneration !== generation || upsert.type !== 'notify') return
      for (const message of upsert.messages) {
        try {
          await onMessage(nextSocket, message)
        } catch (error) {
          logger.error({ errorName: error?.name, errorMessage: safeErrorMessage(error), messageId: message.key?.id }, 'Gagal menangani pesan WhatsApp')
        }
      }
    })

    nextSocket.ev.on('connection.update', (update) => {
      if (currentGeneration !== generation) return
      logger.debug({
        connection: update.connection,
        hasQr: Boolean(update.qr),
        isNewLogin: update.isNewLogin,
        isOnline: update.isOnline,
        receivedPendingNotifications: update.receivedPendingNotifications,
      }, 'Pembaruan koneksi WhatsApp')

      const registered = Boolean(nextSocket.authState?.creds?.registered)
      if (update.qr && !registered && pairingMode === 'qr') {
        logger.info('QR WhatsApp baru tersedia; pindai melalui Perangkat Tertaut')
        qrcode.generate(update.qr, { small: true }, (output) => console.log(output))
      }
      if (update.qr && !registered && pairingMode === 'code' && !pairingCodeRequested) {
        pairingCodeRequested = true
        void nextSocket.requestPairingCode(pairingPhoneNumber)
          .then((code) => {
            logger.info('Pairing code WhatsApp tersedia; masukkan melalui menu Tautkan dengan nomor telepon')
            console.log(`PAIRING CODE WHATSAPP: ${code}`)
          })
          .catch((error) => {
            logger.error({ errorName: error?.name, errorMessage: safeErrorMessage(error) }, 'Gagal meminta pairing code WhatsApp')
          })
      }

      if (update.connection === 'open') {
        status = 'connected'
        reconnectAttempts = 0
        clearTimeout(reconnectTimer)
        logger.info('WhatsApp terhubung')
      }

      if (update.connection === 'close') {
        status = 'disconnected'
        if (stopping) return
        const lastDisconnect = summarizeLastDisconnect(update.lastDisconnect)
        logger.warn({ lastDisconnect, authRegistered: registered }, 'Koneksi WhatsApp terputus')

        if (lastDisconnect.statusCode === DisconnectReason.loggedOut) {
          logger.error('Session WhatsApp telah logout. Jalankan npm run auth:reset secara manual sebelum pairing ulang.')
          return
        }
        if (lastDisconnect.statusCode === DisconnectReason.timedOut && !registered) {
          logger.warn({ lastDisconnect, pairingMode }, 'Pairing WhatsApp tidak selesai atau QR kedaluwarsa.')
        }
        scheduleReconnect()
      }
    })
  }

  return {
    async start() {
      await connect()
    },
    isConnected() {
      return status === 'connected'
    },
    getStatus() {
      return status
    },
    async sendText(number, text) {
      if (status !== 'connected' || !socket) throw new Error('WhatsApp belum terhubung.')
      await socket.sendMessage(`${number}@s.whatsapp.net`, { text })
    },
    async stop() {
      stopping = true
      status = 'disconnected'
      generation += 1
      clearTimeout(reconnectTimer)
      if (socket) {
        socket.ev.removeAllListeners('connection.update')
        socket.ev.removeAllListeners('messages.upsert')
        socket.ev.removeAllListeners('creds.update')
        await credsSaveQueue
        await socket.end(new Error('Aplikasi dihentikan'))
        socket = null
      }
    },
  }
}

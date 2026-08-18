import { loadConfig } from './config.js'
import { createLogger } from './logger.js'
import { openDatabase } from './database.js'
import { createCommandHandler } from './commands.js'
import { createMessageHandler } from './message-handler.js'
import { createWhatsAppClient } from './whatsapp.js'
import { createHealthServer } from './health.js'
import { createScheduler } from './scheduler.js'
import { createDashboardServer } from './dashboard.js'
import { createLocalOcrProvider } from './services/ocr/local-ocr-provider.js'
import { createLocalSttProvider } from './services/stt/local-stt-provider.js'
import { createMediaStore } from './media.js'
import { createProcessingQueue } from './processing-queue.js'
import { createMultimodalProcessor } from './multimodal.js'

let logger = createLogger(process.env.LOG_LEVEL || 'info')
let db
let whatsapp
let health
let scheduler
let dashboard
let shuttingDown = false

async function shutdown(signal, exitCode = 0) {
  if (shuttingDown) return
  shuttingDown = true
  logger.info({ signal }, 'Memulai graceful shutdown')
  try {
    await health?.stop()
    await dashboard?.stop()
    scheduler?.stop()
    await whatsapp?.stop()
    db?.close()
    logger.info('Shutdown selesai')
  } catch (error) {
    exitCode = 1
    logger.error({ err: error }, 'Terjadi error saat shutdown')
  }
  process.exitCode = exitCode
}

async function main() {
  const config = loadConfig()
  logger = createLogger(config.logLevel)
  logger.info({
    botName: config.botName,
    timezone: config.timezone,
    allowedMembers: config.allowedNumbers.size,
    pairingMode: config.pairingMode,
  }, 'Memulai aplikasi')

  db = openDatabase(config.dbPath, { backupDir: config.backupDir, logger, timezone: config.timezone, allowNegativeBalance: config.allowNegativeBalance })
  logger.info({ migrationsApplied: db.migrationResult.applied }, 'Database berhasil dibuka')

  const ocrProvider = createLocalOcrProvider()
  const sttProvider = createLocalSttProvider({ modelPath: config.sttModelPath })
  config.sttReady = () => sttProvider.ready()
  if (config.sttEnabled && !sttProvider.ready()) logger.warn('STT tidak aktif: model tidak ditemukan.')
  const mediaStore = createMediaStore(config)
  const queue = createProcessingQueue({ concurrency: config.mediaProcessingConcurrency, maximum: config.mediaProcessingMaxQueue })
  const multimodal = createMultimodalProcessor({ db, config, logger, ocrProvider, sttProvider, mediaStore, queue })
  const commandHandler = createCommandHandler({ db, config, timezone: config.timezone, isWhatsappConnected: () => whatsapp?.isConnected() ?? false })
  const messageHandler = createMessageHandler({ db, config, logger, handleCommand: commandHandler, multimodal })
  whatsapp = createWhatsAppClient({
    authDir: config.authDir,
    pairingMode: config.pairingMode,
    pairingPhoneNumber: config.pairingPhoneNumber,
    logger,
    onMessage: messageHandler,
  })
  health = createHealthServer({ port: config.port, whatsapp, db, logger })
  await health.start()
  logger.info({ port: config.port }, 'Health server aktif')
  dashboard = createDashboardServer({ db, config, logger })
  if (await dashboard.start()) logger.info({ bind: config.dashboardBind, port: config.dashboardPort }, 'Dashboard read-only aktif')
  await whatsapp.start()
  scheduler = createScheduler({ db, config, logger, mediaStore, sendText: (number, text) => whatsapp.sendText(number, text) })
  scheduler.start()
}

process.once('SIGINT', () => void shutdown('SIGINT', 0))
process.once('SIGTERM', () => void shutdown('SIGTERM', 0))
process.once('uncaughtException', (error) => {
  logger.fatal({ err: error }, 'uncaughtException')
  void shutdown('uncaughtException', 1)
})
process.once('unhandledRejection', (error) => {
  logger.fatal({ err: error }, 'unhandledRejection')
  void shutdown('unhandledRejection', 1)
})

main().catch((error) => {
  logger.fatal({ err: error }, 'Aplikasi gagal dimulai')
  void shutdown('startupError', 1)
})

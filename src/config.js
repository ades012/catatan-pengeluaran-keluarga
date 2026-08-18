import fs from 'node:fs'
import path from 'node:path'
import 'dotenv/config'
import { normalizeAccount } from './accounts.js'

/** Mengubah nomor Indonesia ke bentuk canonical 628.... */
export function canonicalizeIndonesianNumber(input) {
  const value = String(input ?? '').trim()
  if (!/^\+?[0-9\s().-]+$/.test(value)) return null
  let digits = value.replace(/[^0-9]/g, '')
  if (digits.startsWith('0')) digits = `62${digits.slice(1)}`
  if (!/^628\d{7,12}$/.test(digits)) return null
  return digits
}

function parsePositiveInteger(value, name, fallback, maximum = Number.MAX_SAFE_INTEGER) {
  const raw = value === undefined || value === '' ? fallback : Number(value)
  if (!Number.isSafeInteger(raw) || raw <= 0 || raw > maximum) {
    throw new Error(`${name} harus berupa bilangan bulat positif yang valid.`)
  }
  return raw
}

function parseIntegerRange(value, name, fallback, minimum, maximum) {
  const raw = value === undefined || value === '' ? fallback : Number(value)
  if (!Number.isSafeInteger(raw) || raw < minimum || raw > maximum) throw new Error(`${name} harus berupa bilangan bulat ${minimum}-${maximum}.`)
  return raw
}

function parseAllowedNumbers(value) {
  const rawItems = String(value ?? '').split(',').map((item) => item.trim()).filter(Boolean)
  if (rawItems.length === 0) {
    throw new Error('ALLOWED_NUMBERS wajib diisi. Bot tidak akan dijalankan tanpa daftar nomor keluarga.')
  }
  const numbers = rawItems.map(canonicalizeIndonesianNumber)
  if (numbers.some((number) => !number)) {
    throw new Error('ALLOWED_NUMBERS berisi nomor tidak valid. Gunakan format Indonesia, misalnya 6281234567890.')
  }
  return new Set(numbers)
}

function parseNumberSet(value, name, { required = false } = {}) {
  const items = String(value ?? '').split(',').map((item) => item.trim()).filter(Boolean)
  if (required && items.length === 0) throw new Error(`${name} wajib diisi.`)
  const numbers = items.map(canonicalizeIndonesianNumber)
  if (numbers.some((number) => !number)) throw new Error(`${name} berisi nomor Indonesia yang tidak valid.`)
  return new Set(numbers)
}

function parseBoolean(value, name, fallback) {
  const raw = String(value ?? fallback).toLocaleLowerCase('id-ID')
  if (!['true', 'false'].includes(raw)) throw new Error(`${name} harus true atau false.`)
  return raw === 'true'
}

function parseTime(value, name, fallback) {
  const raw = String(value || fallback).trim()
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(raw)) throw new Error(`${name} harus berformat HH:mm.`)
  return raw
}

function ensureWritableDirectory(directory, name) {
  fs.mkdirSync(directory, { recursive: true })
  try { fs.accessSync(directory, fs.constants.R_OK | fs.constants.W_OK) } catch {
    throw new Error(`${name} tidak dapat ditulis: ${directory}. Periksa ownership volume container.`)
  }
}

function parseFamilyNames(value) {
  const names = new Map()
  for (const item of String(value ?? '').split(',').map((part) => part.trim()).filter(Boolean)) {
    const separator = item.indexOf(':')
    if (separator < 1) throw new Error('FAMILY_NAMES tidak valid. Gunakan format nomor:Nama,nomor:Nama.')
    const number = canonicalizeIndonesianNumber(item.slice(0, separator))
    const name = item.slice(separator + 1).trim()
    if (!number || !name || name.length > 80) throw new Error('FAMILY_NAMES berisi nomor atau nama yang tidak valid.')
    names.set(number, name)
  }
  return names
}

/** Membaca dan memvalidasi seluruh konfigurasi startup. */
export function loadConfig(env = process.env) {
  const timezone = env.TZ || 'Asia/Jakarta'
  if (timezone !== 'Asia/Jakarta') {
    throw new Error('TZ harus Asia/Jakarta agar batas hari dan bulan konsisten.')
  }
  try {
    new Intl.DateTimeFormat('id-ID', { timeZone: timezone }).format(new Date())
  } catch {
    throw new Error(`TZ tidak valid: ${timezone}`)
  }

  const pairingMode = String(env.PAIRING_MODE || 'qr').trim().toLocaleLowerCase('id-ID')
  if (!['qr', 'code'].includes(pairingMode)) {
    throw new Error('PAIRING_MODE harus bernilai qr atau code.')
  }
  const rawPairingPhone = String(env.PAIRING_PHONE_NUMBER ?? '').trim()
  const pairingPhoneNumber = rawPairingPhone ? canonicalizeIndonesianNumber(rawPairingPhone) : null
  if (rawPairingPhone && !pairingPhoneNumber) {
    throw new Error('PAIRING_PHONE_NUMBER tidak valid. Gunakan nomor internasional tanpa tanda +, misalnya 6281234567890.')
  }
  if (pairingMode === 'code' && !pairingPhoneNumber) {
    throw new Error('PAIRING_PHONE_NUMBER wajib diisi ketika PAIRING_MODE=code.')
  }

  const monthlyReportEnabled = parseBoolean(env.MONTHLY_REPORT_ENABLED, 'MONTHLY_REPORT_ENABLED', false)
  const weeklyReportEnabled = parseBoolean(env.WEEKLY_REPORT_ENABLED, 'WEEKLY_REPORT_ENABLED', false)
  const backupEnabled = parseBoolean(env.BACKUP_ENABLED, 'BACKUP_ENABLED', true)
  const allowedNumbers = parseAllowedNumbers(env.ALLOWED_NUMBERS)
  const adminNumbers = parseNumberSet(env.ADMIN_NUMBERS, 'ADMIN_NUMBERS')
  const monthlyReportRecipients = parseNumberSet(env.MONTHLY_REPORT_RECIPIENTS, 'MONTHLY_REPORT_RECIPIENTS', { required: monthlyReportEnabled })
  const weeklyReportRecipients = parseNumberSet(env.WEEKLY_REPORT_RECIPIENTS, 'WEEKLY_REPORT_RECIPIENTS')
  for (const number of [...adminNumbers, ...monthlyReportRecipients, ...weeklyReportRecipients]) {
    if (!allowedNumbers.has(number)) throw new Error('Nomor admin dan penerima laporan harus tercantum di ALLOWED_NUMBERS.')
  }
  const dbPath = path.resolve(env.DB_PATH?.trim() || './data/expenses.db')
  const dataDir = path.dirname(dbPath)
  const backupDir = path.resolve(env.BACKUP_DIR?.trim() || path.join(dataDir, 'backups'))
  const exportDir = path.join(dataDir, 'exports')
  const authDir = path.resolve(env.AUTH_DIR?.trim() || './auth')
  const defaultAccount = normalizeAccount(env.DEFAULT_ACCOUNT?.trim() || 'Tidak Ditentukan')
  if (!defaultAccount) throw new Error('DEFAULT_ACCOUNT tidak dikenal. Gunakan salah satu akun bawaan.')
  const config = {
    botName: env.BOT_NAME?.trim() || 'Catatan Pengeluaran Keluarga',
    timezone,
    port: parsePositiveInteger(env.PORT, 'PORT', 3000, 65535),
    logLevel: env.LOG_LEVEL?.trim() || 'info',
    allowedNumbers,
    adminNumbers,
    familyNames: parseFamilyNames(env.FAMILY_NAMES),
    dbPath,
    dataDir,
    authDir,
    backupDir,
    exportDir,
    maxExpenseAmount: parsePositiveInteger(env.MAX_EXPENSE_AMOUNT, 'MAX_EXPENSE_AMOUNT', 1_000_000_000),
    pairingMode,
    pairingPhoneNumber,
    defaultAccount,
    backdateLimitDays: parsePositiveInteger(env.BACKDATE_LIMIT_DAYS, 'BACKDATE_LIMIT_DAYS', 90, 3650),
    monthlyReportEnabled,
    monthlyReportTime: parseTime(env.MONTHLY_REPORT_TIME, 'MONTHLY_REPORT_TIME', '20:00'),
    monthlyReportRecipients,
    weeklyReportEnabled,
    weeklyReportDay: parseIntegerRange(env.WEEKLY_REPORT_DAY, 'WEEKLY_REPORT_DAY', 0, 0, 6),
    weeklyReportTime: parseTime(env.WEEKLY_REPORT_TIME, 'WEEKLY_REPORT_TIME', '20:00'),
    weeklyReportRecipients,
    projectionMinDays: parsePositiveInteger(env.PROJECTION_MIN_DAYS, 'PROJECTION_MIN_DAYS', 5, 28),
    allowNegativeBalance: parseBoolean(env.ALLOW_NEGATIVE_BALANCE, 'ALLOW_NEGATIVE_BALANCE', true),
    accountBalanceWarningEnabled: parseBoolean(env.ACCOUNT_BALANCE_WARNING_ENABLED, 'ACCOUNT_BALANCE_WARNING_ENABLED', true),
    backupEnabled,
    backupTime: parseTime(env.BACKUP_TIME, 'BACKUP_TIME', '02:00'),
    backupRetentionDays: parsePositiveInteger(env.BACKUP_RETENTION_DAYS, 'BACKUP_RETENTION_DAYS', 30, 3650),
  }

  ensureWritableDirectory(config.dataDir, 'Direktori data')
  ensureWritableDirectory(config.backupDir, 'Direktori backup')
  ensureWritableDirectory(config.exportDir, 'Direktori export')
  ensureWritableDirectory(config.authDir, 'Direktori auth')
  return config
}

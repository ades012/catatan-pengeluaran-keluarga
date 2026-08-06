import fs from 'node:fs'
import path from 'node:path'
import 'dotenv/config'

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

  const config = {
    botName: env.BOT_NAME?.trim() || 'Catatan Pengeluaran Keluarga',
    timezone,
    port: parsePositiveInteger(env.PORT, 'PORT', 3000, 65535),
    logLevel: env.LOG_LEVEL?.trim() || 'info',
    allowedNumbers: parseAllowedNumbers(env.ALLOWED_NUMBERS),
    familyNames: parseFamilyNames(env.FAMILY_NAMES),
    dbPath: path.resolve(env.DB_PATH?.trim() || './data/expenses.db'),
    authDir: path.resolve(env.AUTH_DIR?.trim() || './auth'),
    maxExpenseAmount: parsePositiveInteger(env.MAX_EXPENSE_AMOUNT, 'MAX_EXPENSE_AMOUNT', 1_000_000_000),
    pairingMode,
    pairingPhoneNumber,
  }

  fs.mkdirSync(path.dirname(config.dbPath), { recursive: true })
  fs.mkdirSync(config.authDir, { recursive: true })
  return config
}

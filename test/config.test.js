import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { canonicalizeIndonesianNumber, loadConfig } from '../src/config.js'

function validEnv(directory, overrides = {}) {
  return {
    TZ: 'Asia/Jakarta',
    PORT: '3000',
    ALLOWED_NUMBERS: '081234567890',
    FAMILY_NAMES: '6281234567890:Ayah',
    DB_PATH: path.join(directory, 'data', 'test.db'),
    AUTH_DIR: path.join(directory, 'auth'),
    MAX_EXPENSE_AMOUNT: '1000000000',
    PAIRING_MODE: 'qr',
    PAIRING_PHONE_NUMBER: '',
    ...overrides,
  }
}

test('nomor pairing Indonesia dinormalisasi tanpa tanda plus', () => {
  assert.equal(canonicalizeIndonesianNumber('+62 812-3456-7890'), '6281234567890')
  assert.equal(canonicalizeIndonesianNumber('abc6281234567890'), null)
})

test('mode code mewajibkan dan menormalisasi nomor pairing', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'expense-config-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const config = loadConfig(validEnv(directory, { PAIRING_MODE: 'code', PAIRING_PHONE_NUMBER: '+6281234567890' }))
  assert.equal(config.pairingMode, 'code')
  assert.equal(config.pairingPhoneNumber, '6281234567890')
})

test('mode code ditolak tanpa nomor dan mode tidak dikenal ditolak', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'expense-config-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  assert.throws(() => loadConfig(validEnv(directory, { PAIRING_MODE: 'code' })), /PAIRING_PHONE_NUMBER wajib/u)
  assert.throws(() => loadConfig(validEnv(directory, { PAIRING_MODE: 'lain' })), /PAIRING_MODE harus/u)
})

test('konfigurasi keuangan lanjutan divalidasi dan direktori writable dibuat', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'expense-config-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const config = loadConfig(validEnv(directory, {
    ADMIN_NUMBERS: '081234567890', MONTHLY_REPORT_ENABLED: 'true', MONTHLY_REPORT_TIME: '20:00',
    MONTHLY_REPORT_RECIPIENTS: '6281234567890', BACKUP_ENABLED: 'true', BACKUP_TIME: '02:00',
    BACKUP_RETENTION_DAYS: '30', BACKUP_DIR: path.join(directory, 'backups'), DEFAULT_ACCOUNT: 'bca', BACKDATE_LIMIT_DAYS: '90',
  }))
  assert.equal(config.defaultAccount, 'BCA'); assert.equal(config.adminNumbers.has('6281234567890'), true)
  assert.equal(fs.existsSync(config.exportDir), true); assert.equal(fs.existsSync(config.backupDir), true)
  assert.throws(() => loadConfig(validEnv(directory, { MONTHLY_REPORT_ENABLED: 'yes' })), /harus true atau false/u)
  assert.throws(() => loadConfig(validEnv(directory, { BACKUP_TIME: '25:00' })), /HH:mm/u)
})

test('konfigurasi V3 memvalidasi saldo, weekly report, dan proyeksi', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'expense-config-v3-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const config = loadConfig(validEnv(directory, { ALLOW_NEGATIVE_BALANCE: 'false', ACCOUNT_BALANCE_WARNING_ENABLED: 'true', WEEKLY_REPORT_ENABLED: 'true', WEEKLY_REPORT_DAY: '0', WEEKLY_REPORT_TIME: '20:00', WEEKLY_REPORT_RECIPIENTS: '', PROJECTION_MIN_DAYS: '5' }))
  assert.equal(config.allowNegativeBalance, false); assert.equal(config.weeklyReportDay, 0); assert.equal(config.weeklyReportRecipients.size, 0); assert.equal(config.projectionMinDays, 5)
  assert.throws(() => loadConfig(validEnv(directory, { WEEKLY_REPORT_DAY: '7' })), /0-6/u)
  assert.throws(() => loadConfig(validEnv(directory, { PROJECTION_MIN_DAYS: '0' })), /bilangan bulat positif/u)
})

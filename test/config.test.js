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

import test from 'node:test'
import assert from 'node:assert/strict'
import { parseExpense } from '../src/expense-parser.js'

const cases = [
  ['makan 25rb', 25_000, 'makan'],
  ['25k makan', 25_000, 'makan'],
  ['Rp25.000 makan', 25_000, 'makan'],
  ['belanja 1,5jt', 1_500_000, 'belanja'],
  ['belanja 1.5 juta', 1_500_000, 'belanja'],
  ['bensin 50000', 50_000, 'bensin'],
  ['Rp 750.000 bayar kontrakan', 750_000, 'bayar kontrakan'],
  ['belanja 1.500.000', 1_500_000, 'belanja'],
  ['50 ribu bensin', 50_000, 'bensin'],
]

for (const [input, amount, description] of cases) {
  test(`parse ${input}`, () => {
    assert.deepEqual(parseExpense(input), { ok: true, amount, description })
  })
}

test('menolak pesan tanpa nominal', () => assert.equal(parseExpense('makan siang').code, 'NO_AMOUNT'))
test('menolak nominal nol', () => assert.equal(parseExpense('makan 0').code, 'INVALID_AMOUNT'))
test('menolak nominal negatif', () => assert.equal(parseExpense('makan -25000').code, 'INVALID_AMOUNT'))
test('menolak nominal melewati batas', () => assert.equal(parseExpense('mobil 1000001', { maxAmount: 1_000_000 }).code, 'TOO_LARGE'))
test('menolak dua nominal ambigu', () => assert.equal(parseExpense('makan 25rb parkir 5rb').code, 'AMBIGUOUS'))
test('command tidak dianggap transaksi', () => assert.equal(parseExpense('rekap Agustus 2026').code, 'COMMAND'))
test('menolak keterangan kosong', () => assert.equal(parseExpense('25rb').code, 'NO_DESCRIPTION'))
test('nomor telepon tidak dianggap nominal', () => assert.equal(parseExpense('telepon 081234567890').code, 'NO_AMOUNT'))
test('tanggal numerik tidak dianggap nominal', () => assert.equal(parseExpense('belanja 20260806').code, 'NO_AMOUNT'))

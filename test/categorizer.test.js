import test from 'node:test'
import assert from 'node:assert/strict'
import { categorizeExpense } from '../src/categorizer.js'

const cases = [
  ['makan siang', 'Makanan & Minuman'],
  ['pesan grabfood', 'Makanan & Minuman'],
  ['grab ke kantor', 'Transportasi'],
  ['token listrik', 'Tagihan'],
  ['susu anak', 'Anak'],
  ['beli air minum', 'Kebutuhan Rumah Tangga'],
  ['youtube premium', 'Hiburan'],
  ['beli obat', 'Kesehatan'],
  ['sesuatu yang tidak dikenal', 'Lain-lain'],
]

for (const [description, expected] of cases) {
  test(`${description} => ${expected}`, () => assert.equal(categorizeExpense(description), expected))
}

test('pencocokan menggunakan kata utuh, bukan substring', () => {
  assert.equal(categorizeExpense('airsoft baru'), 'Lain-lain')
})

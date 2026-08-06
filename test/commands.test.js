import test from 'node:test'
import assert from 'node:assert/strict'
import { parseCommand } from '../src/commands.js'
import { parseIndonesianMonth } from '../src/formatter.js'

test('command dikenali tanpa memperhatikan kapital dan spasi', () => {
  assert.deepEqual(parseCommand('  Rekap   Bulan Ini '), { name: 'rekap bulan ini' })
  assert.deepEqual(parseCommand('REKAP Agustus 2026'), { name: 'rekap bulan', monthName: 'agustus', year: 2026 })
  assert.deepEqual(parseCommand('konfirmasi hapus 125'), { name: 'konfirmasi hapus', id: 125 })
})

test('nama bulan Indonesia dikenali case-insensitive', () => {
  assert.equal(parseIndonesianMonth('AGUSTUS'), 8)
  assert.equal(parseIndonesianMonth('Desember'), 12)
  assert.equal(parseIndonesianMonth('Foo'), null)
})

import { spawnSync } from 'node:child_process'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createLocalOcrProvider } from '../src/services/ocr/local-ocr-provider.js'

const available = spawnSync('tesseract', ['--version'], { shell: false, windowsHide: true }).status === 0
test('integration OCR lokal tersedia', { skip: !available && 'tesseract tidak tersedia; test integration dilewati' }, () => {
  assert.equal(createLocalOcrProvider().name, 'local-tesseract')
})


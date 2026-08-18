import fs from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createLocalSttProvider } from '../src/services/stt/local-stt-provider.js'

const modelPath = process.env.STT_MODEL_PATH || ''
test('integration STT local model tersedia', { skip: !fs.existsSync(modelPath) && 'model STT tidak tersedia; test integration dilewati' }, () => {
  assert.equal(createLocalSttProvider({ modelPath }).ready(), true)
})


import fs from 'node:fs'
import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'

function run(command, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { shell: false, windowsHide: true }); let stdout = ''; let stderr = ''
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.stdout.on('data', (chunk) => { stdout += chunk.toString() })
    child.stderr.on('data', (chunk) => { stderr += chunk.toString().slice(0, 500) })
    child.once('error', reject); child.once('close', (code) => { clearTimeout(timer); code === 0 ? resolve(stdout) : reject(new Error(`Proses lokal gagal (${code}): ${stderr.slice(0, 200)}`)) })
  })
}

/** whisper.cpp provider; model tidak pernah diunduh otomatis. */
export function createLocalSttProvider({ modelPath, ffmpegCommand = 'ffmpeg', whisperCommand = 'whisper-cli', timeoutMs = 180_000 } = {}) {
  return {
    name: 'local-whisper-cpp',
    ready() { return Boolean(modelPath && fs.existsSync(modelPath)) },
    async transcribe(audioPath) {
      if (!this.ready()) throw new Error('STT_MODEL_MISSING')
      const wav = path.join(os.tmpdir(), `finance-stt-${crypto.randomUUID()}.wav`)
      try {
        await run(ffmpegCommand, ['-nostdin', '-y', '-i', audioPath, '-ar', '16000', '-ac', '1', wav], timeoutMs)
        return (await run(whisperCommand, ['-m', modelPath, '-l', 'id', '-f', wav, '-nt'], timeoutMs)).trim()
      } finally { fs.rmSync(wav, { force: true }) }
    },
  }
}

import { spawn } from 'node:child_process'

function run(command, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { shell: false, windowsHide: true }); let stdout = ''; let stderr = ''
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); if (stdout.length > 2_000_000) child.kill('SIGKILL') })
    child.stderr.on('data', (chunk) => { stderr += chunk.toString().slice(0, 500) })
    child.once('error', reject)
    child.once('close', (code) => { clearTimeout(timer); code === 0 ? resolve(stdout) : reject(new Error(`OCR lokal gagal (${code}): ${stderr.slice(0, 200)}`)) })
  })
}

export function createLocalOcrProvider({ command = 'tesseract', timeoutMs = 60_000 } = {}) {
  return { name: 'local-tesseract', async extractText(imagePath) { return run(command, [imagePath, 'stdout', '-l', 'ind+eng', '--psm', '6'], timeoutMs) } }
}


import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline/promises'
import 'dotenv/config'

const projectAuthDir = path.resolve(process.cwd(), 'auth')
const configuredAuthDir = process.env.AUTH_DIR?.trim()
const useProjectAuthOnWindows = process.platform === 'win32' && configuredAuthDir?.replaceAll('\\', '/') === '/app/auth'
const authDir = useProjectAuthOnWindows || !configuredAuthDir ? projectAuthDir : path.resolve(configuredAuthDir)
const root = path.parse(authDir).root
const forbiddenTargets = new Set([root, path.resolve(process.cwd()), path.resolve(os.homedir())])
const targetIsSymlink = fs.existsSync(authDir) && fs.lstatSync(authDir).isSymbolicLink()

if (targetIsSymlink || forbiddenTargets.has(authDir) || !path.basename(authDir).toLocaleLowerCase('en-US').startsWith('auth')) {
  console.error(`Menolak target auth yang tidak aman: ${authDir}`)
  process.exitCode = 1
} else if (!process.stdin.isTTY || !process.stdout.isTTY) {
  console.error('Reset auth memerlukan terminal interaktif agar konfirmasi tidak dapat dilewati.')
  process.exitCode = 1
} else {
  const prompt = readline.createInterface({ input: process.stdin, output: process.stdout })
  try {
    console.log(`Direktori auth yang akan dikosongkan: ${authDir}`)
    console.log('Database tidak akan disentuh. Pastikan service bot sudah dihentikan.')
    const answer = await prompt.question('Ketik RESET AUTH untuk melanjutkan: ')
    if (answer !== 'RESET AUTH') {
      console.log('Reset auth dibatalkan; tidak ada file yang dihapus.')
    } else {
      fs.mkdirSync(authDir, { recursive: true })
      const entries = fs.readdirSync(authDir, { withFileTypes: true })
      for (const entry of entries) {
        if (entry.name === '.gitkeep') continue
        fs.rmSync(path.join(authDir, entry.name), { recursive: true, force: true })
      }
      console.log('Auth state berhasil dikosongkan. Jalankan bot untuk pairing ulang.')
    }
  } finally {
    prompt.close()
  }
}

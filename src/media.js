import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp'])
export const AUDIO_MIMES = new Set(['audio/ogg', 'audio/opus', 'audio/mpeg', 'audio/mp4'])

export function normalizeMediaMime(value) {
  return String(value ?? '').split(';', 1)[0].trim().toLocaleLowerCase('en-US')
}

const MAGIC = [
  { mime: 'image/jpeg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/png', test: (b) => b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) },
  { mime: 'image/webp', test: (b) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP' },
  { mime: 'audio/ogg', test: (b) => b.subarray(0, 4).toString() === 'OggS' },
  { mime: 'audio/mpeg', test: (b) => b.subarray(0, 3).toString() === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) },
  { mime: 'audio/mp4', test: (b) => b.subarray(4, 8).toString() === 'ftyp' },
]

export function sniffMime(buffer, declaredMime) {
  declaredMime = normalizeMediaMime(declaredMime)
  const detected = MAGIC.find((item) => item.test(buffer))?.mime
  if (declaredMime === 'audio/opus' && detected === 'audio/ogg') return declaredMime
  return detected === declaredMime ? detected : null
}

export function sha256(buffer) { return crypto.createHash('sha256').update(buffer).digest('hex') }

/** Penyimpanan media menggunakan nama UUID; nama user tidak pernah menjadi path. */
export function createMediaStore(config) {
  function validate(buffer, mime, kind) {
    mime = normalizeMediaMime(mime)
    const allowed = kind === 'image' ? IMAGE_MIMES : AUDIO_MIMES
    const maximum = kind === 'image' ? config.maxImageSizeBytes : config.maxAudioSizeBytes
    if (!allowed.has(mime)) throw new Error('Tipe media tidak didukung.')
    if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > maximum) throw new Error(`Ukuran ${kind === 'image' ? 'gambar' : 'audio'} melewati batas.`)
    if (!sniffMime(buffer, mime)) throw new Error('Isi media tidak sesuai dengan tipe yang dilaporkan.')
  }
  function temporary(buffer, mime, kind) {
    mime = normalizeMediaMime(mime)
    validate(buffer, mime, kind)
    const id = crypto.randomUUID(); const extension = kind === 'image' ? '.img' : '.audio'
    const filename = path.join(config.mediaTempDir, `${id}${extension}`)
    fs.writeFileSync(filename, buffer, { mode: 0o600, flag: 'wx' })
    return { id, path: filename, mime, hash: sha256(buffer), cleanup: () => { try { fs.rmSync(filename, { force: true }) } catch { /* cleanup best-effort */ } } }
  }
  function archive(temp) {
    if (!config.mediaStorageEnabled) return null
    const relativePath = `${temp.id}.bin`; const destination = path.resolve(config.mediaArchiveDir, relativePath)
    if (!destination.startsWith(`${path.resolve(config.mediaArchiveDir)}${path.sep}`)) throw new Error('Path media tidak aman.')
    fs.copyFileSync(temp.path, destination, fs.constants.COPYFILE_EXCL)
    return { fileId: temp.id, relativePath }
  }
  function cleanupOld(now = Date.now()) {
    const cutoff = now - config.mediaRetentionHours * 3_600_000; let removed = 0
    for (const directory of [config.mediaTempDir, ...(config.mediaStorageEnabled ? [config.mediaArchiveDir] : [])]) {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (!entry.isFile() || entry.name === '.gitkeep') continue
        const filename = path.join(directory, entry.name); if (fs.statSync(filename).mtimeMs < cutoff) { fs.rmSync(filename, { force: true }); removed += 1 }
      }
    }
    return removed
  }
  return { validate, temporary, archive, cleanupOld }
}

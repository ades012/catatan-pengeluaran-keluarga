export const ACCOUNTS = ['Cash', 'BCA', 'Mandiri', 'BRI', 'BNI', 'GoPay', 'DANA', 'OVO', 'ShopeePay', 'Kartu Kredit', 'Tidak Ditentukan']

const ALIASES = new Map(ACCOUNTS.map((name) => [name.toLocaleLowerCase('id-ID'), name]))
ALIASES.set('tunai', 'Cash')
ALIASES.set('kartu kredit', 'Kartu Kredit')
ALIASES.set('tidak ditentukan', 'Tidak Ditentukan')

export function normalizeAccount(value) {
  return ALIASES.get(String(value ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('id-ID')) ?? null
}

/** Mengambil suffix "via akun" tanpa mengganggu deskripsi. */
export function parseAccountSuffix(text, fallback = 'Tidak Ditentukan', resolver = normalizeAccount) {
  const match = String(text).trim().match(/^(.*?)\s+via\s+(.+?)\s*$/iu)
  if (!match) return { ok: true, text: String(text).trim(), account: fallback }
  const account = resolver(match[2])
  if (!account) return { ok: false, message: `Akun "${match[2]}" tidak dikenal. Ketik *akun* untuk melihat daftar.` }
  return { ok: true, text: match[1].trim(), account }
}

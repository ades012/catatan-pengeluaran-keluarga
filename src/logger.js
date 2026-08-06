import pino from 'pino'

/** Menyamarkan nomor telepon agar aman dicatat di log. */
export function maskPhone(number) {
  const value = String(number ?? '')
  if (value.length <= 7) return '***'
  return `${value.slice(0, 5)}****${value.slice(-4)}`
}

export function createLogger(level = 'info') {
  return pino({
    level,
    base: undefined,
    redact: {
      paths: ['auth', 'creds', 'credentials', 'keys', 'rawMessage', 'message', 'phoneNumber', 'pairingPhoneNumber', 'pairingCode'],
      censor: '[DISEMBUNYIKAN]',
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  })
}

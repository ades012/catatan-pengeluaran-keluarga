export function assertSttProvider(provider) {
  if (!provider || typeof provider.transcribe !== 'function') throw new Error('STT provider harus menyediakan transcribe(audioPath).')
  return provider
}


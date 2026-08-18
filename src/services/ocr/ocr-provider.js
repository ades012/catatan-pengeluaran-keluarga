export function assertOcrProvider(provider) {
  if (!provider || typeof provider.extractText !== 'function') throw new Error('OCR provider harus menyediakan extractText(imagePath).')
  return provider
}


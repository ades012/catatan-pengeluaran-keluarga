/** Queue bounded in-memory khusus OCR/STT. */
export function createProcessingQueue({ concurrency = 1, maximum = 20 } = {}) {
  let active = 0; const pending = []
  function drain() {
    while (active < concurrency && pending.length) {
      const item = pending.shift(); active += 1
      Promise.resolve().then(item.work).then(item.resolve, item.reject).finally(() => { active -= 1; drain() })
    }
  }
  return {
    add(work) {
      if (active + pending.length >= maximum) return Promise.reject(Object.assign(new Error('QUEUE_FULL'), { code: 'QUEUE_FULL' }))
      return new Promise((resolve, reject) => { pending.push({ work, resolve, reject }); drain() })
    },
    size() { return active + pending.length },
  }
}


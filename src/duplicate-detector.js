function normalize(value) { return String(value ?? '').toLocaleLowerCase('id-ID').replace(/[^\p{L}\d]+/gu, ' ').trim() }

function similarity(left, right) {
  const a = new Set(normalize(left).split(' ').filter(Boolean)); const b = new Set(normalize(right).split(' ').filter(Boolean))
  if (!a.size || !b.size) return 0
  const intersection = [...a].filter((item) => b.has(item)).length
  return intersection / new Set([...a, ...b]).size
}

/** Duplicate detector exact dan heuristic tanpa embedding/AI. */
export function detectDuplicate(db, candidate, { windowMinutes = 1440 } = {}) {
  const exact = db.findExactSourceDuplicate({ sourceMessageId: candidate.sourceMessageId, sourceHash: candidate.sourceHash, externalReference: candidate.externalReference })
  if (exact) return { level: 'exact', transaction: exact }
  if (!candidate.amount || !candidate.transactionDate) return { level: 'none' }
  const center = new Date(candidate.transactionDate)
  if (Number.isNaN(center.getTime())) return { level: 'none' }
  const delta = windowMinutes * 60_000
  const nearby = db.findDuplicateCandidates(candidate.amount, new Date(center.getTime() - delta).toISOString(), new Date(center.getTime() + delta).toISOString(), candidate.senderNumber)
  const possible = nearby.find((row) => {
    const accountMatches = !candidate.account || !row.account || normalize(candidate.account) === normalize(row.account)
    const merchantScore = similarity(candidate.merchant || candidate.description, row.merchant || row.description)
    return accountMatches && merchantScore >= 0.5
  })
  return possible ? { level: 'possible', transaction: possible } : { level: 'none' }
}

export { similarity as descriptionSimilarity }


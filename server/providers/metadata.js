function normalizeTitle(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^a-z0-9\u3000-\u303f\u3040-\u30ff\u3400-\u9fff]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveEpisodeCount(primary, sources) {
  const candidates = sources
    .map(source => ({ source: source.provider, value: Number.isInteger(source.total) ? source.total : null }))
    .filter(candidate => candidate.value !== null && candidate.value >= 0);
  if (!candidates.length) return { value: null, confidence: 'Unknown' };

  const counts = new Map();
  for (const candidate of candidates) counts.set(candidate.value, (counts.get(candidate.value) || 0) + 1);
  const highestCount = Math.max(...counts.values());
  const agreed = [...counts.entries()].filter(([, count]) => count === highestCount);

  if (counts.size === 1) {
    return { value: candidates[0].value, confidence: candidates.length >= 2 ? 'Multiple sources agree' : 'Verified' };
  }
  if (agreed.length === 1) {
    const value = agreed[0][0];
    return { value, confidence: 'Sources disagree' };
  }
  return { value: primary?.total ?? null, confidence: 'Sources disagree' };
}

function resolveEpisodeDuration(primary, sources) {
  const candidates = sources
    .map(source => ({ source: source.provider, value: Number.isInteger(source.epLength) ? source.epLength : null }))
    .filter(candidate => candidate.value !== null && candidate.value > 0);
  if (!candidates.length) return { value: null, confidence: 'Unknown' };
  const counts = new Map();
  for (const candidate of candidates) counts.set(candidate.value, (counts.get(candidate.value) || 0) + 1);
  if (counts.size === 1) return { value: candidates[0].value, confidence: candidates.length >= 2 ? 'Multiple sources agree' : 'Verified' };
  if (primary?.epLength) return { value: primary.epLength, confidence: 'Sources disagree' };
  return { value: null, confidence: 'Sources disagree' };
}

function providerMetadata(source) {
  return {
    provider: source.provider,
    externalId: source.externalId,
    malId: source.malId || null,
    providerType: source.providerType || null,
    mediaType: source.mediaType || null,
    progressUnit: source.progressUnit || null,
    releaseStatus: source.releaseStatus || null,
    releaseObservedAt: source.releaseObservedAt || null,
    hasUpcomingContinuation: Boolean(source.hasUpcomingContinuation),
    total: source.total ?? null,
    epLength: source.epLength ?? null,
    season: source.season ?? null,
    format: source.format ?? null,
    airingStatus: source.airingStatus || null,
    startDate: source.startDate || '',
    endDate: source.endDate || '',
    url: source.url || ''
  };
}

module.exports = { normalizeTitle, resolveEpisodeCount, resolveEpisodeDuration, providerMetadata };

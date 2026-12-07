// Public GraphQL metadata. Identity batches and inventories have independent cache keys.
const config = require('../config');
const cache = require('../cache');
const { request, ProviderError } = require('../http');

const fields = 'id malId franchise kind episodes episodesAired status';
const identityQuery = `query ($ids: String!) { animes(ids: $ids, limit: 50, order: id) { ${fields} } }`;
const inventoryQuery = `query ($franchise: String!, $page: PositiveInt!) {
  animes(franchise: $franchise, limit: 50, page: $page, order: id) {
    ${fields} related { relationKind anime { id } }
  }
}`;
const validId = id => /^[1-9]\d{0,9}$/.test(String(id));
const validKey = key => typeof key === 'string' && /^[a-z0-9_-]{1,200}$/i.test(key);
const problem = (message, code = 'INVALID_RESPONSE') => new ProviderError('Shikimori', message, 502, code);
const inflight = new Map();
let queue = Promise.resolve();
let queued = 0, nextStart = 0, retryAt = 0, failures = 0;

function requireEnabled() {
  if (!config.shikimori.enabled) throw new ProviderError('Shikimori', 'Shikimori is disabled.', 503, 'NOT_CONFIGURED');
}

function shared(key, run) {
  if (!inflight.has(key)) inflight.set(key, run().finally(() => inflight.delete(key)));
  return inflight.get(key);
}

function query(document, variables) {
  if (queued >= 12) throw new ProviderError('Shikimori', 'Provider queue is busy.', 429, 'RATE_LIMITED', '10');
  queued++;
  const work = queue.then(async () => {
    if (retryAt > Date.now()) throw new ProviderError('Shikimori', 'Provider is cooling down.', 429, 'RATE_LIMITED', String(Math.ceil((retryAt - Date.now()) / 1000)));
    if (nextStart > Date.now()) await new Promise(resolve => setTimeout(resolve, nextStart - Date.now()));
    nextStart = Date.now() + 800;
    try {
      const json = await request('Shikimori', config.shikimori.url, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': config.shikimori.userAgent },
        body: JSON.stringify({ query: document, variables })
      }, Math.min(config.upstreamTimeoutMs, 5000));
      if (json?.errors?.length) throw problem('Shikimori returned GraphQL errors.', 'UPSTREAM_GRAPHQL_ERROR');
      if (!Array.isArray(json?.data?.animes) || json.data.animes.length > 50) throw problem('Invalid anime page.');
      failures = 0;
      return json.data.animes;
    } catch (error) {
      failures++;
      const retry = error.retryAfter;
      const deadline = /^\d+$/.test(retry || '') ? Date.now() + Number(retry) * 1000 : Date.parse(retry);
      retryAt = Math.max(deadline || 0, Date.now() + Math.min(300_000, 5000 * 2 ** Math.min(failures - 1, 6)));
      throw error;
    }
  }).finally(() => { queued--; });
  queue = work.catch(() => {});
  return work;
}

function normalize(row) {
  if (!validId(row?.id) || (row.malId != null && !validId(row.malId))
    || (row.franchise != null && !validKey(row.franchise))) throw problem('Invalid anime identity.');
  return { provider: 'shikimori', mediaType: 'anime', providerId: String(row.id),
    malId: row.malId == null ? null : String(row.malId), franchiseKey: row.franchise ?? null,
    status: ['released', 'ongoing', 'anons'].includes(row.status) ? row.status : 'unknown',
    format: typeof row.kind === 'string' ? row.kind : null,
    episodes: Number.isSafeInteger(row.episodes) && row.episodes > 0 ? row.episodes : null,
    airedEpisodeCount: Number.isSafeInteger(row.episodesAired) && row.episodesAired > 0 ? row.episodesAired : null };
}

async function identities(ids) {
  requireEnabled();
  if (!Array.isArray(ids) || !ids.length || ids.length > 25 || !ids.every(validId)) {
    throw new ProviderError('Shikimori', 'Supply 1–25 numeric MAL identities.', 400, 'BAD_QUERY');
  }
  const unique = [...new Set(ids.map(String))].sort();
  const keyFor = id => 'shikimori:anime:mal:' + id;
  const missing = unique.filter(id => cache.get(keyFor(id)) === undefined);
  if (missing.length) await shared('identity:' + missing.join(','), async () => {
    const rows = await query(identityQuery, { ids: missing.join(',') });
    const observedAt = new Date().toISOString();
    const found = new Map();
    const seen = new Set();
    for (const raw of rows) {
      const row = normalize(raw);
      // ids filters Shikimori IDs. Only the returned MAL identity verifies the crosswalk.
      if (!missing.includes(row.providerId) || !missing.includes(row.malId) || seen.has(row.providerId) || found.has(row.malId)) throw problem('Ambiguous MAL identity response.');
      seen.add(row.providerId);
      found.set(row.malId, { ...row, observedAt });
    }
    for (const id of missing) cache.set(keyFor(id), found.get(id) || null, 30_000);
  });
  return unique.map(id => cache.get(keyFor(id))).filter(Boolean);
}

async function fetchInventory(franchiseKey) {
  const members = [], issues = [];
  const seenMal = new Set();
  let lastId = 0, inventoryComplete = false;
  const observedAt = new Date().toISOString();
  for (let page = 1; page <= 12; page++) {
    try {
      const rows = await query(inventoryQuery, { franchise: franchiseKey, page });
      const batch = rows.map(raw => {
        const member = normalize(raw);
        if (member.franchiseKey !== franchiseKey || Number(member.providerId) <= lastId
          || (member.malId && seenMal.has(member.malId))) throw problem('Inconsistent franchise page.');
        lastId = Number(member.providerId);
        if (member.malId) seenMal.add(member.malId);
        if (!Array.isArray(raw.related)) throw problem('Missing relationship evidence.');
        const continuations = raw.related.filter(link => ['sequel', 'prequel'].includes(link?.relationKind) && validId(link.anime?.id))
          .map(link => String(link.anime.id));
        return { ...member, continuations };
      });
      members.push(...batch);
      if (rows.length < 50) { inventoryComplete = members.length > 0; break; }
    } catch (error) {
      issues.push(error.code || 'UPSTREAM_ERROR');
      break;
    }
  }
  if (!inventoryComplete && !issues.length) issues.push(members.length ? 'PAGE_LIMIT' : 'EMPTY_INVENTORY');
  return { provider: 'shikimori', mediaType: 'anime', franchiseKey, observedAt, members, inventoryComplete, issues,
    freshnessHours: config.releaseEvidenceHours };
}

async function inventory(malId) {
  const [identity] = await identities([malId]);
  if (!identity?.franchiseKey) throw new ProviderError('Shikimori', 'No verified franchise identity.', 404, 'NO_FRANCHISE');
  const key = 'shikimori:inventory:anime:' + identity.franchiseKey;
  const result = cache.get(key) || await shared(key, async () => {
    const data = await fetchInventory(identity.franchiseKey);
    return cache.set(key, data, data.inventoryComplete ? config.cacheTtlMs : 5000);
  });
  if (!result.members.some(row => row.providerId === identity.providerId && row.malId === identity.malId)) {
    return { ...result, identity, inventoryComplete: false, members: [], issues: [...result.issues, 'ROOT_MISSING'] };
  }
  return { ...result, identity };
}

module.exports = { identities, inventory, requireEnabled };

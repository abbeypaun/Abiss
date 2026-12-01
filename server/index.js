// Abiss backend: a small, dependency-free Node server.
// - Serves the Abiss frontend (../abiss.html) from the same origin.
// - Exposes /api/{anime,tv,books,games}/search and /api/details.
// - Keeps every API secret on the server. Nothing secret is sent to the browser.
//
// Start with:  node server/index.js   (or: npm start)
const http = require('http');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const cache = require('./cache');
const { ProviderError } = require('./http');
const anilist = require('./providers/anilist');
const tmdb = require('./providers/tmdb');
const tvmaze = require('./providers/tvmaze');
const googleBooks = require('./providers/googleBooks');
const openLibrary = require('./providers/openLibrary');
const igdb = require('./providers/igdb');
const metadata = require('./providers/metadata');

const ROOT = path.resolve(__dirname, '..');
const APP_FILE = path.join(ROOT, 'abiss.html');
const animeInflight = new Map();
const ANIME_SEARCH_TTL_MS = 5 * 60 * 1000;

function logSearchMetric(details) {
  if (config.searchDiagnostics) console.info('[search-metrics]', JSON.stringify(details));
}

function cachedAnimeSearch(query) {
  const key = `anime:anilist:${query.trim().toLowerCase()}`;
  const cached = cache.get(key);
  if (cached) {
    logSearchMetric({ provider: 'AniList', cache: 'hit' });
    return Promise.resolve({ results: cached, cached: true });
  }
  if (animeInflight.has(key)) {
    logSearchMetric({ provider: 'AniList', cache: 'inflight' });
    return animeInflight.get(key).then(results => ({ results, cached: false }));
  }

  logSearchMetric({ provider: 'AniList', cache: 'miss' });
  const startedAt = Date.now();
  const request = anilist.search(query).then(results => {
    logSearchMetric({ provider: 'AniList', durationMs: Date.now() - startedAt, resultCount: results.length });
    if (results.length) cache.set(key, results, ANIME_SEARCH_TTL_MS);
    return results;
  }).catch(error => {
    logSearchMetric({ provider: 'AniList', durationMs: Date.now() - startedAt, failed: true });
    throw error;
  }).finally(() => animeInflight.delete(key));
  animeInflight.set(key, request);
  return request.then(results => ({ results, cached: false }));
}

// Each category: ordered providers. The first one that returns results wins.
// A provider is skipped when it is not configured; a failure moves to the next.
const CHAINS = {
  anime: [
    { name: 'AniList', run: anilist.search }
  ],
  tv: [
    { name: 'TMDB', run: tmdb.search, requires: tmdb.isConfigured },
    { name: 'TVMaze', run: tvmaze.search }
  ],
  books: [
    { name: 'Google Books', run: googleBooks.search },
    { name: 'Open Library', run: openLibrary.search }
  ],
  games: [
    { name: 'IGDB', run: igdb.search, requires: igdb.isConfigured }
  ]
};

function send(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  });
  res.end(JSON.stringify(body));
}

function sendError(res, status, code, message, provider = null) {
  send(res, status, { ok: false, error: { code, message, provider } });
}

async function runAnimeSearch(query) {
  const startedAt = Date.now();
  const primary = await cachedAnimeSearch(query);
  const results = primary.results.map(result => ({
    ...result,
    episodeCountNote: result.format === 'OVA' || result.format === 'ONA'
      ? 'This result may represent a special or alternate format; regular series episodes may be listed separately.'
      : 'Regular main-series count when available; specials may be listed separately.',
    providerMetadata: [metadata.providerMetadata(result)],
    providerIds: { anilist: result.externalId, mal: result.malId || null },
    seasonInfo: {
      season: result.season || null,
      year: result.year || null,
      format: result.format || null
    }
  }));
  logSearchMetric({ provider: 'anime-search', cache: primary.cached ? 'hit' : 'miss', durationMs: Date.now() - startedAt });
  return { ok: true, category: 'anime', query, provider: 'AniList', results, warnings: [], cached: primary.cached };
}

function matchTvShow(primary, secondaries) {
  if (primary.imdbId) {
    const byImdb = secondaries.find(s => s.imdbId && s.imdbId === primary.imdbId);
    if (byImdb) return byImdb;
  }
  if (primary.tvdbId) {
    const byTvdb = secondaries.find(s => s.tvdbId && s.tvdbId === primary.tvdbId);
    if (byTvdb) return byTvdb;
  }
  const titles = metadata.normalizeTitle(primary.title);
  return secondaries.find(s => metadata.normalizeTitle(s.title) === titles) || null;
}

async function runTvSearch(cacheKey, query) {
  const warnings = [];
  const providers = [];
  if (tmdb.isConfigured()) providers.push(measureProvider('TMDB', () => tmdb.search(query)).then(results => ({ name: 'TMDB', results })).catch(error => { warnings.push(`TMDB: ${error.message}`); return { name: 'TMDB', results: [] }; }));
  else warnings.push('TMDB is not configured');
  providers.push(measureProvider('TVMaze', () => tvmaze.search(query)).then(results => ({ name: 'TVMaze', results })).catch(error => { warnings.push(`TVMaze: ${error.message}`); return { name: 'TVMaze', results: [] }; }));

  const groups = await Promise.all(providers);
  const tmdbResults = groups.find(g => g.name === 'TMDB')?.results || [];
  const tvmazeResults = groups.find(g => g.name === 'TVMaze')?.results || [];
  const primaryResults = tmdbResults.length ? tmdbResults : tvmazeResults;

  const results = primaryResults.map(primary => {
    const secondary = tmdbResults.includes(primary) ? matchTvShow(primary, tvmazeResults) : null;
    const sources = [primary, ...(secondary ? [secondary] : [])];
    const totals = metadata.resolveEpisodeCount(primary, sources);
    const durations = metadata.resolveEpisodeDuration(primary, sources);
    const seasons = primary.seasons?.length ? primary.seasons : (secondary?.seasons || []);
    return {
      ...primary,
      total: totals.value,
      epLength: durations.value,
      seasonCount: primary.seasonCount ?? secondary?.seasonCount ?? null,
      seasons,
      metadataConfidence: totals.confidence === 'Sources disagree' || durations.confidence === 'Sources disagree'
        ? 'Sources disagree'
        : totals.confidence !== 'Unknown' ? totals.confidence : durations.confidence,
      episodeCountNote: 'Regular episodes; season 0 specials are listed separately when available.',
      providerMetadata: sources.map(metadata.providerMetadata),
      providerIds: { tmdb: primary.provider === 'TMDB' ? primary.externalId : secondary?.externalId || null, tvmaze: primary.provider === 'TVMaze' ? primary.externalId : secondary?.externalId || null, tvdb: primary.tvdbId || secondary?.tvdbId || null, imdb: primary.imdbId || secondary?.imdbId || null }
    };
  });

  const payload = { ok: true, category: 'tv', query, provider: tmdbResults.length && tvmazeResults.length ? 'TMDB + TVMaze' : tmdbResults.length ? 'TMDB' : 'TVMaze', results, warnings, cached: false };
  return cache.set(cacheKey, payload, config.cacheTtlMs);
}

async function measureProvider(provider, run) {
  const startedAt = Date.now();
  try {
    const result = await run();
    logSearchMetric({ provider, durationMs: Date.now() - startedAt, resultCount: result.length });
    return result;
  } catch (error) {
    logSearchMetric({ provider, durationMs: Date.now() - startedAt, failed: true });
    throw error;
  }
}

async function runChain(category, query) {
  const cacheKey = `search:${category}:${query.toLowerCase()}`;
  const cached = cache.get(cacheKey);
  if (cached) {
    logSearchMetric({ provider: `${category}-search`, cache: 'hit' });
    return { ...cached, cached: true };
  }

  if (category === 'anime') {
    return runAnimeSearch(query);
  }
  if (category === 'tv') {
    return runTvSearch(cacheKey, query);
  }

  const warnings = [];
  const failures = [];
  let attempted = 0;

  for (const provider of CHAINS[category]) {
    if (provider.requires && !provider.requires()) {
      warnings.push(`${provider.name} is not configured`);
      continue;
    }
    attempted += 1;
    try {
      const results = await measureProvider(provider.name, () => provider.run(query));
      if (results.length > 0) {
        const payload = { ok: true, category, query, provider: provider.name, results, warnings, cached: false };
        return cache.set(cacheKey, payload, config.cacheTtlMs);
      }
      warnings.push(`${provider.name} returned no results`);
    } catch (err) {
      const e = err instanceof ProviderError ? err : new ProviderError(provider.name, err.message);
      failures.push(e);
      warnings.push(`${e.provider}: ${e.message}`);
      console.warn(`[search] ${category} via ${provider.name} failed:`, e.message);
    }
  }

  // Nothing configured for this category at all.
  if (attempted === 0) {
    const names = CHAINS[category].map(p => p.name).join(', ');
    throw new ProviderError(names, `${names} is not configured. See .env.example for setup instructions.`, 503, 'NOT_CONFIGURED');
  }
  // Every attempted provider failed with an error (not just empty results).
  if (failures.length === attempted) {
    const names = failures.map(f => f.provider).join(' and ');
    const timedOut = failures.every(f => f.code === 'UPSTREAM_TIMEOUT');
    throw new ProviderError(names, `${names} could not be reached.`, timedOut ? 504 : 502, timedOut ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_ERROR');
  }
  // Providers responded but none had matches.
  return { ok: true, category, query, provider: null, results: [], warnings, cached: false };
}

function handleSearch(category) {
  return async (req, res, url) => {
    const query = (url.searchParams.get('q') || '').trim();
    if (query.length < 2) {
      return sendError(res, 400, 'BAD_QUERY', 'Please enter at least 2 characters.');
    }
    if (query.length > 120) {
      return sendError(res, 400, 'BAD_QUERY', 'Search text is too long.');
    }
    const startedAt = Date.now();
    try {
      const payload = await runChain(category, query);
      logSearchMetric({ provider: `${category}-search`, durationMs: Date.now() - startedAt, cache: payload.cached ? 'hit' : 'miss' });
      return send(res, 200, payload);
    } catch (err) {
      logSearchMetric({ provider: `${category}-search`, durationMs: Date.now() - startedAt, failed: true });
      const status = err.status || 502;
      const code = err.code || 'UPSTREAM_ERROR';
      const message = status === 503 || status === 504 || status === 502
        ? (status === 503 ? err.message : `${err.message} Please try again in a moment.`)
        : 'Search failed. Please try again.';
      return sendError(res, status, code, message, err.provider || null);
    }
  };
}

async function runDetails(category, provider, id) {
  const safeId = String(id || '');
  if (!/^[1-9]\d*$/.test(safeId)) {
    throw new ProviderError('Details', 'A valid provider item ID is required.', 400, 'BAD_QUERY');
  }
  const cacheKey = `details:${category}:${provider}:${safeId}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  let result;
  if (category === 'tv' && provider === 'TMDB') result = await tmdb.details(safeId);
  else if (category === 'tv' && provider === 'TVMaze') result = await tvmaze.details(safeId);
  else if (category === 'games' && provider === 'IGDB') result = await igdb.details(safeId);
  else throw new ProviderError('Details', 'Details are not available for this provider.', 400, 'BAD_QUERY');

  return cache.set(cacheKey, result, config.cacheTtlMs);
}

async function handleDetails(req, res, url) {
  const category = url.searchParams.get('category') || '';
  const provider = url.searchParams.get('provider') || '';
  const id = url.searchParams.get('id') || '';
  try {
    const details = await runDetails(category, provider, id);
    return send(res, 200, { ok: true, category, provider, ...details });
  } catch (err) {
    const status = err.status || 502;
    const message = status < 500 || status === 503
      ? err.message
      : `${err.message} Please try again in a moment.`;
    return sendError(res, status, err.code || 'UPSTREAM_ERROR', message, err.provider || provider || null);
  }
}

const routes = {
  '/api/anime/search': handleSearch('anime'),
  '/api/tv/search': handleSearch('tv'),
  '/api/books/search': handleSearch('books'),
  '/api/games/search': handleSearch('games')
};

function health(res) {
  send(res, 200, {
    ok: true,
    service: 'abiss-backend',
    providers: {
      anilist: 'ready (no key required)',
      tmdb: tmdb.isConfigured() ? 'configured' : 'missing TMDB_READ_ACCESS_TOKEN or TMDB_API_KEY',
      tvmaze: 'ready (no key required)',
      googleBooks: config.googleBooks.apiKey ? 'configured (key)' : 'ready (anonymous, lower quota)',
      openLibrary: 'ready (no key required)',
      igdb: igdb.isConfigured() ? 'configured' : 'missing TWITCH_CLIENT_ID or TWITCH_CLIENT_SECRET'
    }
  });
}

function serveApp(res) {
  fs.readFile(APP_FILE, (err, data) => {
    if (err) return sendError(res, 500, 'APP_MISSING', 'abiss.html was not found next to the server folder.');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  if (req.method === 'OPTIONS') return send(res, 204, '');
  if (req.method !== 'GET') return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Only GET is supported.');

  if (url.pathname === '/api/health') return health(res);
  if (routes[url.pathname]) return routes[url.pathname](req, res, url);
  if (url.pathname === '/api/details') return handleDetails(req, res, url);
  if (url.pathname.startsWith('/api/')) return sendError(res, 404, 'NOT_FOUND', 'Unknown API endpoint.');
  if (url.pathname === '/' || url.pathname === '/abiss.html') return serveApp(res);

  sendError(res, 404, 'NOT_FOUND', 'Not found.');
});

if (require.main === module) {
  server.listen(config.port, () => {
    console.log(`Abiss running at http://localhost:${config.port}`);
    console.log(`Health check: http://localhost:${config.port}/api/health`);
  });
}

module.exports = { server, runChain, runAnimeSearch, runDetails, CHAINS };

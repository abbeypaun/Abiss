// Abiss backend: a small, dependency-free Node server.
// - Serves the Abiss frontend (../abiss.html) from the same origin.
// - Exposes /api/{anime,tv,books,games}/search with one consistent JSON shape.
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

const ROOT = path.resolve(__dirname, '..');
const APP_FILE = path.join(ROOT, 'abiss.html');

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

async function runChain(category, query) {
  const cacheKey = `search:${category}:${query.toLowerCase()}`;
  const cached = cache.get(cacheKey);
  if (cached) return { ...cached, cached: true };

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
      const results = await provider.run(query);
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
    try {
      const payload = await runChain(category, query);
      return send(res, 200, payload);
    } catch (err) {
      const status = err.status || 502;
      const code = err.code || 'UPSTREAM_ERROR';
      const message = status === 503 || status === 504 || status === 502
        ? (status === 503 ? err.message : `${err.message} Please try again in a moment.`)
        : 'Search failed. Please try again.';
      return sendError(res, status, code, message, err.provider || null);
    }
  };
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

module.exports = { server, runChain, CHAINS };

// Central configuration. Values come from environment variables only.
// Never hard-code secrets here and never send them to the browser.
// Load ../.env (if present) without any dependency. Existing environment variables win.
const fs = require('fs');
const path = require('path');
const envFile = path.join(__dirname, '..', '.env');
if (!process.env.NODE_TEST_CONTEXT && process.env.NODE_ENV !== 'test' && fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
    if (m && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}

const env = process.env;
const releaseEvidenceHours = Number(env.RELEASE_EVIDENCE_HOURS || 24);

module.exports = {
  port: parseInt(env.PORT || '3000', 10),
  upstreamTimeoutMs: parseInt(env.UPSTREAM_TIMEOUT_MS || '8000', 10),
  cacheTtlMs: parseInt(env.CACHE_TTL_MS || String(10 * 60 * 1000), 10),
  releaseEvidenceHours: Number.isInteger(releaseEvidenceHours) && releaseEvidenceHours >= 1 && releaseEvidenceHours <= 168 ? releaseEvidenceHours : 24,
  searchDiagnostics: !['0', 'false', 'off'].includes((env.SEARCH_DIAGNOSTICS || 'true').toLowerCase()),
  shikimori: {
    enabled: /^(1|true|on)$/i.test(env.SHIKIMORI_ENABLED || ''),
    url: env.SHIKIMORI_API_URL || 'https://shikimori.io/api/graphql',
    userAgent: env.SHIKIMORI_USER_AGENT || 'ABISS'
  },
  tmdb: {
    readAccessToken: env.TMDB_READ_ACCESS_TOKEN || '',
    apiKey: env.TMDB_API_KEY || ''
  },
  igdb: {
    clientId: env.TWITCH_CLIENT_ID || env.IGDB_CLIENT_ID || '',
    clientSecret: env.TWITCH_CLIENT_SECRET || ''
  },
  googleBooks: {
    apiKey: env.GOOGLE_BOOKS_API_KEY || ''
  }
};

// The Movie Database (TMDB): primary provider for TV shows.
// Requires TMDB_READ_ACCESS_TOKEN (preferred) or TMDB_API_KEY in the environment.
const config = require('../config');
const cache = require('../cache');
const { request, ProviderError } = require('../http');

const BASE = 'https://api.themoviedb.org/3';
const IMG = 'https://image.tmdb.org/t/p/w500';

function isConfigured() {
  return Boolean(config.tmdb.readAccessToken || config.tmdb.apiKey);
}

function authParts() {
  if (config.tmdb.readAccessToken) {
    return { query: '', headers: { Authorization: `Bearer ${config.tmdb.readAccessToken}`, Accept: 'application/json' } };
  }
  return { query: `&api_key=${encodeURIComponent(config.tmdb.apiKey)}`, headers: { Accept: 'application/json' } };
}

async function genreMap() {
  const cached = cache.get('tmdb:genres');
  if (cached) return cached;
  const auth = authParts();
  const json = await request('TMDB', `${BASE}/genre/tv/list?language=en-US${auth.query}`, { headers: auth.headers });
  const map = Object.fromEntries((json.genres || []).map(g => [g.id, g.name]));
  return cache.set('tmdb:genres', map, 24 * 60 * 60 * 1000);
}

async function search(query) {
  if (!isConfigured()) {
    throw new ProviderError('TMDB', 'TMDB is not configured. Set TMDB_READ_ACCESS_TOKEN or TMDB_API_KEY.', 503, 'NOT_CONFIGURED');
  }
  const auth = authParts();
  const [json, genres] = await Promise.all([
    request('TMDB', `${BASE}/search/tv?query=${encodeURIComponent(query)}&include_adult=false&language=en-US&page=1${auth.query}`, { headers: auth.headers }),
    genreMap().catch(() => ({}))
  ]);
  return (json.results || []).slice(0, 8).map(show => ({
    provider: 'TMDB',
    externalId: String(show.id),
    category: 'TV Show',
    title: show.name || show.original_name || 'Untitled',
    originalTitle: show.original_name && show.original_name !== show.name ? show.original_name : '',
    description: show.overview || '',
    total: 0,
    epLength: 45,
    seriesStatus: 'ongoing',
    image: show.poster_path ? IMG + show.poster_path : '',
    backdrop: show.backdrop_path ? `https://image.tmdb.org/t/p/w780${show.backdrop_path}` : '',
    tags: (show.genre_ids || []).map(id => genres[id]).filter(Boolean),
    year: show.first_air_date ? show.first_air_date.substring(0, 4) : '',
    subtitle: show.original_language ? show.original_language.toUpperCase() : '',
    score: show.vote_average ? Math.round(show.vote_average * 10) / 10 : null,
    url: `https://www.themoviedb.org/tv/${show.id}`
  }));
}

module.exports = { search, isConfigured };

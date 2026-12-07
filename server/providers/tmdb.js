// The Movie Database (TMDB): primary provider for TV shows.
// Requires TMDB_READ_ACCESS_TOKEN (preferred) or TMDB_API_KEY in the environment.
const config = require('../config');
const cache = require('../cache');
const { request, ProviderError } = require('../http');

const BASE = 'https://api.themoviedb.org/3';
const IMG = 'https://image.tmdb.org/t/p/original';

function isConfigured() {
  return Boolean(config.tmdb.readAccessToken || config.tmdb.apiKey);
}

function authParts() {
  if (config.tmdb.readAccessToken) {
    return { query: '', headers: { Authorization: `Bearer ${config.tmdb.readAccessToken}`, Accept: 'application/json' } };
  }
  return { query: `&api_key=${encodeURIComponent(config.tmdb.apiKey)}`, headers: { Accept: 'application/json' } };
}

function episodeData(detail) {
  const regularSeasons = (detail.seasons || []).filter(s => s.season_number > 0);
  const total = Number.isInteger(detail.number_of_episodes)
    ? detail.number_of_episodes
    : regularSeasons.reduce((sum, season) => sum + (season.episode_count || 0), 0) || null;
  const episodeRuntime = (detail.episode_run_time || []).find(runtime => Number.isFinite(runtime) && runtime > 0);
  const lastEpisodeRuntime = detail.last_episode_to_air?.runtime;
  return {
    regularSeasons,
    seasonCount: detail.number_of_seasons ?? (regularSeasons.length || null),
    total,
    epLength: episodeRuntime || (Number.isFinite(lastEpisodeRuntime) && lastEpisodeRuntime > 0 ? lastEpisodeRuntime : null)
  };
}

async function details(id) {
  if (!isConfigured()) {
    throw new ProviderError('TMDB', 'TMDB is not configured. Set TMDB_READ_ACCESS_TOKEN or TMDB_API_KEY.', 503, 'NOT_CONFIGURED');
  }
  const auth = authParts();
  const detail = await request('TMDB', `${BASE}/tv/${id}?language=en-US${auth.query}`, { headers: auth.headers });
  const episodes = episodeData(detail);
  const hasUpcomingContinuation = Boolean(detail.next_episode_to_air || detail.in_production);
  return {
    total: episodes.total,
    epLength: episodes.epLength,
    releaseStatus: detail.status || null,
    releaseObservedAt: detail.status ? new Date().toISOString() : null,
    airingStatus: detail.status || null,
    hasUpcomingContinuation
  };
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
  const shows = (json.results || []).slice(0, 8);
  return Promise.all(shows.map(async show => {
    let detail = show;
    try {
      detail = await request('TMDB', `${BASE}/tv/${show.id}?language=en-US&append_to_response=external_ids${auth.query}`, { headers: auth.headers });
    } catch (_) {}
    const episodes = episodeData(detail);
    const hasUpcomingContinuation = Boolean(detail.next_episode_to_air || detail.in_production);
    return {
      provider: 'TMDB',
      externalId: String(show.id),
      imdbId: detail.external_ids?.imdb_id || null,
      tvdbId: detail.external_ids?.tvdb_id ? String(detail.external_ids.tvdb_id) : null,
      category: 'TV Show',
      title: show.name || show.original_name || 'Untitled',
      originalTitle: show.original_name && show.original_name !== show.name ? show.original_name : '',
      description: show.overview || detail.overview || '',
      total: episodes.total,
      epLength: episodes.epLength,
      seriesStatus: detail.status === 'Ended' || detail.status === 'Canceled' ? 'finished' : 'ongoing',
      releaseStatus: detail.status || null,
      releaseObservedAt: detail.status ? new Date().toISOString() : null,
      airingStatus: detail.status || null,
      hasUpcomingContinuation,
      seasonCount: episodes.seasonCount,
      seasons: episodes.regularSeasons.map(s => ({ seasonNumber: s.season_number, episodeCount: s.episode_count || null, name: s.name || '', episodeInfo: null })),
      image: show.poster_path ? IMG + show.poster_path : '',
      backdrop: show.backdrop_path ? `https://image.tmdb.org/t/p/w780${show.backdrop_path}` : '',
      tags: (show.genre_ids || []).map(id => genres[id]).filter(Boolean),
      year: show.first_air_date ? show.first_air_date.substring(0, 4) : '',
      subtitle: show.original_language ? show.original_language.toUpperCase() : '',
      score: show.vote_average ? Math.round(show.vote_average * 10) / 10 : null,
      url: `https://www.themoviedb.org/tv/${show.id}`
    };
  }));
}

module.exports = { search, details, isConfigured };

// TVMaze: fallback for TV shows when TMDB is not configured. No API key required.
const { request } = require('../http');

async function details(id) {
  const show = await request('TVMaze', `https://api.tvmaze.com/shows/${id}`);
  const runtime = show.averageRuntime || show.runtime;
  return {
    total: null,
    epLength: Number.isFinite(runtime) && runtime > 0 ? runtime : null,
    releaseStatus: show.status || null,
    releaseObservedAt: new Date().toISOString(),
    airingStatus: show.status || null
  };
}

async function search(query) {
  const json = await request('TVMaze', `https://api.tvmaze.com/search/shows?q=${encodeURIComponent(query)}`);
  const entries = (Array.isArray(json) ? json : []).slice(0, 8);
  const releaseObservedAt = new Date().toISOString();
  return Promise.all(entries.map(async ({ show }) => {
    let episodes = [];
    try {
      const episodeJson = await request('TVMaze', `https://api.tvmaze.com/shows/${show.id}/episodes`);
      episodes = Array.isArray(episodeJson) ? episodeJson : [];
    } catch (_) {}
    const regular = episodes.filter(ep => Number(ep.season) > 0);
    const seasonMap = new Map();
    for (const ep of regular) {
      const n = ep.season;
      const current = seasonMap.get(n) || { seasonNumber: n, episodeCount: 0, name: '', episodes: [] };
      current.episodeCount += 1;
      current.episodes.push({ number: ep.number, name: ep.name || '', runtime: ep.runtime || show.runtime || null });
      seasonMap.set(n, current);
    }
    const seasons = [...seasonMap.values()];
    return {
      provider: 'TVMaze',
      externalId: String(show.id),
      tvdbId: show.externals?.thetvdb ? String(show.externals.thetvdb) : null,
      imdbId: show.externals?.imdb || null,
      category: 'TV Show',
      title: show.name,
      originalTitle: '',
      description: (show.summary || '').replace(/<[^>]+>/g, '').trim(),
      total: regular.length || null,
      epLength: show.averageRuntime || show.runtime || null,
      seriesStatus: show.status === 'Ended' ? 'finished' : 'ongoing',
      releaseStatus: show.status || null,
      releaseObservedAt,
      airingStatus: show.status || null,
      seasonCount: seasons.length || null,
      seasons,
      image: show.image?.original || show.image?.medium || '',
      tags: show.genres || [],
      year: show.premiered ? show.premiered.substring(0, 4) : '',
      subtitle: [show.network?.name, show.language].filter(Boolean).join(' · '),
      score: show.rating?.average || null,
      url: show.url || ''
    };
  }));
}

module.exports = { search, details };

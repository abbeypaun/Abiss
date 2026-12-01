// TVMaze: fallback for TV shows when TMDB is not configured. No API key required.
const { request } = require('../http');

async function search(query) {
  const json = await request('TVMaze', `https://api.tvmaze.com/search/shows?q=${encodeURIComponent(query)}`);
  return (Array.isArray(json) ? json : []).slice(0, 8).map(({ show }) => ({
    provider: 'TVMaze',
    externalId: String(show.id),
    category: 'TV Show',
    title: show.name,
    originalTitle: '',
    description: (show.summary || '').replace(/<[^>]+>/g, '').trim(),
    total: 0,
    epLength: show.averageRuntime || show.runtime || 45,
    seriesStatus: show.status === 'Ended' ? 'finished' : 'ongoing',
    image: show.image?.original || show.image?.medium || '',
    tags: show.genres || [],
    year: show.premiered ? show.premiered.substring(0, 4) : '',
    subtitle: [show.network?.name, show.language].filter(Boolean).join(' · '),
    score: show.rating?.average || null,
    url: show.url || ''
  }));
}

module.exports = { search };

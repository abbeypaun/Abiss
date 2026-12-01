// Jikan (unofficial MyAnimeList API): anime fallback. No API key required.
const { request } = require('../http');

async function search(query) {
  const json = await request('Jikan', `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(query)}&limit=8`);
  return (json.data || []).map(item => {
    const match = item.duration && item.duration.match(/(\d+)\s*min/);
    return {
      provider: 'Jikan',
      externalId: String(item.mal_id),
      category: 'Anime',
      title: item.title_english || item.title,
      originalTitle: item.title_japanese || '',
      description: (item.synopsis || '').trim(),
      total: item.episodes || 0,
      epLength: match ? parseInt(match[1], 10) : 24,
      seriesStatus: item.status === 'Finished Airing' ? 'finished' : 'ongoing',
      image: item.images?.jpg?.large_image_url || item.images?.jpg?.image_url || '',
      tags: (item.genres || []).map(g => g.name),
      year: item.year || '',
      subtitle: [item.type, item.studios?.[0]?.name].filter(Boolean).join(' · '),
      score: item.score || null,
      url: item.url || ''
    };
  });
}

module.exports = { search };

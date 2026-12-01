// AniList GraphQL: primary provider for anime. No API key required.
const { request } = require('../http');

const QUERY = `
query ($search: String) {
  Page(page: 1, perPage: 8) {
    media(search: $search, type: ANIME, sort: SEARCH_MATCH) {
      id siteUrl
      title { romaji english native }
      coverImage { large }
      description(asHtml: false)
      episodes duration status seasonYear season format averageScore genres
      studios(isMain: true) { nodes { name } }
    }
  }
}`;

function stripHtml(text) {
  return (text || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

async function search(query) {
  const json = await request('AniList', 'https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query: QUERY, variables: { search: query } })
  });
  const list = json?.data?.Page?.media || [];
  return list.map(m => ({
    provider: 'AniList',
    externalId: String(m.id),
    category: 'Anime',
    title: m.title.english || m.title.romaji || m.title.native || 'Untitled',
    originalTitle: m.title.native || '',
    description: stripHtml(m.description),
    total: m.episodes || 0,
    epLength: m.duration || 24,
    seriesStatus: m.status === 'FINISHED' ? 'finished' : 'ongoing',
    image: m.coverImage?.large || '',
    tags: m.genres || [],
    year: m.seasonYear || '',
    subtitle: [m.format, m.season ? m.season.toLowerCase() : '', m.studios?.nodes?.[0]?.name].filter(Boolean).join(' · '),
    score: m.averageScore ? Math.round(m.averageScore / 10 * 10) / 10 : null,
    url: m.siteUrl || ''
  }));
}

module.exports = { search };

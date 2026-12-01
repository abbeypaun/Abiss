// AniList GraphQL: primary provider for anime. No API key required.
const { request } = require('../http');

const QUERY = `
query ($search: String) {
  Page(page: 1, perPage: 8) {
    media(search: $search, type: ANIME, sort: SEARCH_MATCH) {
      id idMal siteUrl
      title { romaji english native }
      coverImage { large }
      description(asHtml: false)
      episodes duration status seasonYear season format averageScore genres
      startDate { year month day } endDate { year month day }
      nextAiringEpisode { episode airingAt }
      studios(isMain: true) { nodes { name } }
    }
  }
}`;

function stripHtml(text) {
  return (text || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

async function search(query, { timeoutMs = 4500 } = {}) {
  const json = await request('AniList', 'https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query: QUERY, variables: { search: query } })
  }, timeoutMs);
  const list = json?.data?.Page?.media || [];
  return list.map(m => ({
    provider: 'AniList',
    externalId: String(m.id),
    malId: m.idMal ? String(m.idMal) : null,
    category: 'Anime',
    title: m.title.english || m.title.romaji || m.title.native || 'Untitled',
    originalTitle: m.title.native || '',
    romajiTitle: m.title.romaji || '',
    englishTitle: m.title.english || '',
    description: stripHtml(m.description),
    total: Number.isInteger(m.episodes) ? m.episodes : null,
    epLength: Number.isInteger(m.duration) ? m.duration : null,
    seriesStatus: m.status === 'FINISHED' ? 'finished' : m.status === 'NOT_YET_RELEASED' ? 'not-yet-released' : 'ongoing',
    image: m.coverImage?.large || '',
    tags: m.genres || [],
    year: m.seasonYear || m.startDate?.year || '',
    season: m.season ? m.season.toLowerCase() : null,
    format: m.format || null,
    airingStatus: m.status || null,
    startDate: m.startDate ? [m.startDate.year, m.startDate.month, m.startDate.day].filter(Boolean).join('-') : '',
    endDate: m.endDate ? [m.endDate.year, m.endDate.month, m.endDate.day].filter(Boolean).join('-') : '',
    nextEpisode: m.nextAiringEpisode?.episode || null,
    subtitle: [m.format, m.season ? m.season.toLowerCase() : '', m.studios?.nodes?.[0]?.name].filter(Boolean).join(' · '),
    score: m.averageScore ? Math.round(m.averageScore / 10 * 10) / 10 : null,
    url: m.siteUrl || ''
  }));
}

module.exports = { search };

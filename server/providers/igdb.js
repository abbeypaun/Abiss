// IGDB (Twitch): game search. Requires TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET.
// Tokens are obtained server-side and cached until shortly before expiry.
const config = require('../config');
const cache = require('../cache');
const { request, ProviderError } = require('../http');

function isConfigured() {
  return Boolean(config.igdb.clientId && config.igdb.clientSecret);
}

async function getAccessToken() {
  const cached = cache.get('igdb:token');
  if (cached) return cached;
  const body = new URLSearchParams({
    client_id: config.igdb.clientId,
    client_secret: config.igdb.clientSecret,
    grant_type: 'client_credentials'
  });
  const json = await request('Twitch', 'https://id.twitch.tv/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body
  });
  if (!json.access_token) throw new ProviderError('Twitch', 'Twitch did not return an access token', 502, 'AUTH_FAILED');
  // Refresh one minute before expiry.
  cache.set('igdb:token', json.access_token, Math.max(60, (json.expires_in || 3600) - 60) * 1000);
  return json.access_token;
}

async function search(query) {
  if (!isConfigured()) {
    throw new ProviderError('IGDB', 'IGDB is not configured. Set TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET.', 503, 'NOT_CONFIGURED');
  }
  const token = await getAccessToken();
  const safeQuery = query.replace(/["\\]/g, '');
  const apicalypse = `search "${safeQuery}"; fields name,summary,first_release_date,cover.image_id,platforms.name,genres.name,involved_companies.company.name,involved_companies.developer,involved_companies.publisher,total_rating,url; limit 8;`;
  const games = await request('IGDB', 'https://api.igdb.com/v4/games', {
    method: 'POST',
    headers: { 'Client-ID': config.igdb.clientId, Authorization: `Bearer ${token}`, 'Content-Type': 'text/plain', Accept: 'application/json' },
    body: apicalypse
  });
  return (games || []).map(g => {
    const companies = g.involved_companies || [];
    const developers = companies.filter(c => c.developer).map(c => c.company?.name).filter(Boolean);
    const publishers = companies.filter(c => c.publisher).map(c => c.company?.name).filter(Boolean);
    const platforms = (g.platforms || []).map(p => p.name).filter(Boolean);
    const year = g.first_release_date ? new Date(g.first_release_date * 1000).getUTCFullYear() : '';
    return {
      provider: 'IGDB',
      externalId: String(g.id),
      category: 'Game',
      title: g.name || 'Untitled',
      originalTitle: '',
      description: g.summary || '',
      total: 0,
      epLength: 60,
      seriesStatus: 'finished',
      image: g.cover?.image_id ? `https://images.igdb.com/igdb/image/upload/t_cover_big/${g.cover.image_id}.jpg` : '',
      tags: (g.genres || []).map(x => x.name).filter(Boolean),
      year,
      subtitle: [developers[0], platforms.slice(0, 3).join(', ')].filter(Boolean).join(' · '),
      score: g.total_rating ? Math.round(g.total_rating / 10 * 10) / 10 : null,
      platforms,
      developers,
      publishers,
      url: g.url || ''
    };
  });
}

async function details(id) {
  if (!isConfigured()) {
    throw new ProviderError('IGDB', 'IGDB is not configured. Set TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET.', 503, 'NOT_CONFIGURED');
  }
  const token = await getAccessToken();
  const result = await request('IGDB', 'https://api.igdb.com/v4/game_time_to_beats', {
    method: 'POST',
    headers: { 'Client-ID': config.igdb.clientId, Authorization: `Bearer ${token}`, 'Content-Type': 'text/plain', Accept: 'application/json' },
    body: `fields hastily,normally,completely,count; where game_id = ${id}; limit 1;`
  });
  const timeToBeat = Array.isArray(result) ? result[0] : null;
  const seconds = timeToBeat?.normally || timeToBeat?.hastily || timeToBeat?.completely || null;
  const playtimeHours = Number.isFinite(seconds) && seconds > 0
    ? Math.round((seconds / 3600) * 10) / 10
    : null;
  return { total: playtimeHours, playtimeHours, epLength: 60 };
}

module.exports = { search, details, isConfigured };

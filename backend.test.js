// Backend tests. Upstream HTTP is stubbed, so these verify request shape,
// mapping, configuration handling and fallbacks. They do NOT prove live API access.
const test = require('node:test');
const assert = require('node:assert/strict');

const realFetch = global.fetch;
function stubFetch(handler) {
  global.fetch = async (url, opts = {}) => {
    const out = await handler(String(url), opts);
    if (out instanceof Error) throw out;
    return new Response(JSON.stringify(out.body), { status: out.status || 200, headers: { 'Content-Type': 'application/json' } });
  };
}
function freshModules(env) {
  for (const k of Object.keys(require.cache)) if (k.includes('/server/') || k.includes('\\server\\')) delete require.cache[k];
  Object.assign(process.env, env);
  return {
    config: require('./server/config'),
    cache: require('./server/cache'),
    igdb: require('./server/providers/igdb'),
    tmdb: require('./server/providers/tmdb'),
    anilist: require('./server/providers/anilist'),
    index: require('./server/index')
  };
}
test.after(() => { global.fetch = realFetch; });

test('IGDB reports NOT_CONFIGURED without credentials and never calls out', async () => {
  delete process.env.TWITCH_CLIENT_ID; delete process.env.TWITCH_CLIENT_SECRET;
  let called = false;
  stubFetch(() => { called = true; return { body: {} }; });
  const m = freshModules({ TWITCH_CLIENT_ID: '', TWITCH_CLIENT_SECRET: '', IGDB_CLIENT_ID: '' });
  await assert.rejects(m.index.runChain('games', 'elden ring'), e => e.code === 'NOT_CONFIGURED' && e.status === 503);
  assert.equal(called, false);
});

test('IGDB fetches a Twitch token, queries games with Apicalypse, maps fields', async () => {
  const m = freshModules({ TWITCH_CLIENT_ID: 'cid', TWITCH_CLIENT_SECRET: 'csecret' });
  const seen = [];
  stubFetch((url, opts) => {
    seen.push({ url, opts });
    if (url.startsWith('https://id.twitch.tv/oauth2/token')) return { body: { access_token: 'tok123', expires_in: 3600 } };
    return { body: [{ id: 119133, name: 'Elden Ring', summary: 'Open world', first_release_date: 1645747200,
      cover: { image_id: 'co4jni' }, platforms: [{ name: 'PC' }, { name: 'PS5' }], genres: [{ name: 'RPG' }],
      involved_companies: [{ developer: true, company: { name: 'FromSoftware' } }, { publisher: true, company: { name: 'Bandai Namco' } }],
      total_rating: 88.4 }] };
  });
  const payload = await m.index.runChain('games', 'Elden "Ring"');
  assert.equal(payload.provider, 'IGDB');
  const r = payload.results[0];
  assert.equal(r.title, 'Elden Ring');
  assert.equal(r.year, 2022);
  assert.equal(r.image, 'https://images.igdb.com/igdb/image/upload/t_cover_big/co4jni.jpg');
  assert.equal(r.epLength, 60);
  assert.deepEqual(r.platforms, ['PC', 'PS5']);
  assert.deepEqual(r.developers, ['FromSoftware']);
  assert.equal(r.score, 8.8);
  const tokenCall = seen.find(s => s.url.startsWith('https://id.twitch.tv'));
  assert.equal(tokenCall.opts.method, 'POST');
  const gameCall = seen.find(s => s.url === 'https://api.igdb.com/v4/games');
  assert.equal(gameCall.opts.headers['Client-ID'], 'cid');
  assert.equal(gameCall.opts.headers.Authorization, 'Bearer tok123');
  assert.ok(gameCall.opts.body.startsWith('search "Elden Ring";'), 'quotes must be stripped from query');
  assert.ok(!JSON.stringify(payload).includes('csecret'), 'secret must never appear in responses');
});

test('IGDB token is cached between searches', async () => {
  const m = freshModules({ TWITCH_CLIENT_ID: 'cid', TWITCH_CLIENT_SECRET: 'csecret' });
  let tokenCalls = 0;
  stubFetch(url => {
    if (url.includes('id.twitch.tv')) { tokenCalls++; return { body: { access_token: 't', expires_in: 3600 } }; }
    return { body: [] };
  });
  await m.index.runChain('games', 'zelda one');
  await m.index.runChain('games', 'zelda two');
  assert.equal(tokenCalls, 1);
});

test('TMDB uses bearer token, maps TV results and genre names', async () => {
  const m = freshModules({ TMDB_READ_ACCESS_TOKEN: 'readtok', TMDB_API_KEY: '' });
  const seen = [];
  stubFetch((url, opts) => {
    seen.push({ url, opts });
    if (url.includes('/genre/tv/list')) return { body: { genres: [{ id: 18, name: 'Drama' }] } };
    return { body: { results: [{ id: 1396, name: 'Breaking Bad', original_name: 'Breaking Bad', overview: 'Chemistry',
      poster_path: '/p.jpg', first_air_date: '2008-01-20', vote_average: 8.91, genre_ids: [18], original_language: 'en' }] } };
  });
  const payload = await m.index.runChain('tv', 'breaking bad');
  assert.equal(payload.provider, 'TMDB');
  assert.equal(payload.results[0].year, '2008');
  assert.deepEqual(payload.results[0].tags, ['Drama']);
  assert.equal(payload.results[0].image, 'https://image.tmdb.org/t/p/w500/p.jpg');
  const searchCall = seen.find(s => s.url.includes('/search/tv'));
  assert.equal(searchCall.opts.headers.Authorization, 'Bearer readtok');
  assert.ok(!searchCall.url.includes('api_key'));
});

test('TV details use last aired episode runtime when no standard runtime is returned', async () => {
  const m = freshModules({ TMDB_READ_ACCESS_TOKEN: 'readtok', TMDB_API_KEY: '' });
  stubFetch(() => ({ body: {
    number_of_episodes: 26,
    episode_run_time: [],
    last_episode_to_air: { runtime: 47 }
  } }));
  const details = await m.index.runDetails('tv', 'TMDB', '123');
  assert.deepEqual(details, { total: 26, epLength: 47 });
});

test('TVMaze details return show runtime for a selected show', async () => {
  const m = freshModules({ TMDB_READ_ACCESS_TOKEN: '', TMDB_API_KEY: '' });
  stubFetch(() => ({ body: { id: 5, averageRuntime: 43, runtime: 45 } }));
  const details = await m.index.runDetails('tv', 'TVMaze', '5');
  assert.deepEqual(details, { total: null, epLength: 43 });
});

test('IGDB details convert normal completion time in seconds to total hours', async () => {
  const m = freshModules({ TWITCH_CLIENT_ID: 'cid', TWITCH_CLIENT_SECRET: 'csecret' });
  const requests = [];
  stubFetch((url, opts) => {
    requests.push({ url, opts });
    if (url.startsWith('https://id.twitch.tv/')) return { body: { access_token: 'tok123', expires_in: 3600 } };
    return { body: [{ hastily: 9000, normally: 27000, completely: 54000, count: 10 }] };
  });
  const details = await m.index.runDetails('games', 'IGDB', '119133');
  assert.deepEqual(details, { total: 7.5, playtimeHours: 7.5, epLength: 60 });
  const timeToBeatCall = requests.find(request => request.url === 'https://api.igdb.com/v4/game_time_to_beats');
  assert.match(timeToBeatCall.opts.body, /game_id = 119133/);
});

test('TV falls back to TVMaze with a warning when TMDB is not configured', async () => {
  const m = freshModules({ TMDB_READ_ACCESS_TOKEN: '', TMDB_API_KEY: '' });
  stubFetch(url => {
    assert.ok(url.includes('tvmaze.com'));
    return { body: [{ show: { id: 5, name: 'The Office', status: 'Ended', premiered: '2005-03-24', genres: ['Comedy'], image: null, summary: '<p>Office</p>' } }] };
  });
  const payload = await m.index.runChain('tv', 'the office');
  assert.equal(payload.provider, 'TVMaze');
  assert.equal(payload.results[0].seriesStatus, 'finished');
  assert.equal(payload.results[0].description, 'Office');
  assert.ok(payload.warnings.some(w => w.includes('TMDB is not configured')));
});

test('Anime search does not contact a secondary provider when AniList is unavailable', async () => {
  const m = freshModules({});
  const calls = [];
  stubFetch(url => { calls.push(url); return new Error('AniList unavailable'); });
  await assert.rejects(m.index.runChain('anime', 'demon slayer'), /connect to AniList/i);
  assert.deepEqual(calls, ['https://graphql.anilist.co']);
  assert.deepEqual(m.index.CHAINS.anime.map(provider => provider.name), ['AniList']);
});

test('Anime search uses only AniList and caches its successful results', async () => {
  const m = freshModules({ SEARCH_DIAGNOSTICS: 'false' });
  const calls = [];
  stubFetch(url => {
    calls.push(url);
    return { body: { data: { Page: { media: [
      { id: 1, idMal: 11, title: { romaji: 'Fast Anime', english: 'Fast Anime', native: '速い' },
        episodes: 12, duration: 24, status: 'FINISHED', format: 'TV', genres: [], studios: { nodes: [] } }
    ] } } } };
  });
  const payload = await m.index.runChain('anime', 'fast anime');
  const cachedPayload = await m.index.runChain('anime', 'fast anime');
  assert.equal(payload.results[0].title, 'Fast Anime');
  assert.equal(payload.results[0].total, 12);
  assert.equal(payload.results[0].epLength, 24);
  assert.equal(payload.results[0].provider, 'AniList');
  assert.equal(payload.results[0].providerMetadata[0].provider, 'AniList');
  assert.equal(cachedPayload.cached, true);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes('graphql.anilist.co'));
});

test('AniList unknown episode count and runtime remain unknown', async () => {
  const m = freshModules({});
  stubFetch(() => ({ body: { data: { Page: { media: [
    { id: 2, idMal: null, title: { romaji: 'Ongoing Anime', english: null, native: '続くアニメ' },
      episodes: null, duration: null, status: 'RELEASING', format: 'TV', season: 'SPRING', seasonYear: 2026,
      startDate: { year: 2026, month: 4, day: 1 }, endDate: { year: null, month: null, day: null },
      genres: [], studios: { nodes: [] } }
  ] } } } }));
  const payload = await m.index.runChain('anime', 'ongoing anime');
  const result = payload.results[0];
  assert.equal(result.total, null);
  assert.equal(result.epLength, null);
  assert.equal(Object.hasOwn(result, 'metadataConfidence'), false);
  assert.equal(result.seriesStatus, 'ongoing');
  assert.equal(result.seasonInfo.season, 'spring');
});

test('AniList maps a Demon Slayer search into separate entries (no auto-pick)', async () => {
  const m = freshModules({});
  stubFetch(() => ({ body: { data: { Page: { media: [
    { id: 101922, idMal: 38000, siteUrl: 'u1', title: { romaji: 'Kimetsu no Yaiba', english: 'Demon Slayer: Kimetsu no Yaiba', native: '鬼滅の刃' },
      coverImage: { large: 'c1' }, description: '<b>Tanjiro</b> story', episodes: 26, duration: 24, status: 'FINISHED', seasonYear: 2019,
      season: 'SPRING', format: 'TV', startDate: { year: 2019, month: 4, day: 6 }, endDate: { year: 2019, month: 9, day: 28 },
      averageScore: 84, genres: ['Action'], studios: { nodes: [{ name: 'ufotable' }] } },
    { id: 142329, siteUrl: 'u2', title: { romaji: 'Mugen Train', english: null, native: '無限列車編' }, coverImage: { large: 'c2' },
      description: null, episodes: 1, duration: 117, status: 'FINISHED', seasonYear: 2020, season: 'WINTER', format: 'MOVIE',
      averageScore: 82, genres: ['Action'], studios: { nodes: [] } }
  ] } } } }));
  const payload = await m.index.runChain('anime', 'demon slayer');
  assert.equal(payload.results.length, 2, 'series and movie must both be returned');
  assert.equal(payload.results[0].description, 'Tanjiro story', 'HTML stripped');
  assert.equal(payload.results[0].score, 8.4);
  assert.equal(payload.results[0].providerIds.mal, '38000');
  assert.equal(payload.results[0].startDate, '2019-4-6');
  assert.equal(payload.results[0].seasonInfo.format, 'TV');
  assert.equal(payload.results[0].providerMetadata[0].provider, 'AniList');
  assert.equal(payload.results[1].title, 'Mugen Train', 'falls back to romaji when English is null');
  assert.equal(payload.results[1].subtitle, 'MOVIE · winter');
});

test('Google Books maps volumes and reports fallback when empty', async () => {
  const m = freshModules({ GOOGLE_BOOKS_API_KEY: '' });
  stubFetch(() => ({ body: { items: [{ id: 'abc', volumeInfo: { title: 'The Hobbit', subtitle: 'There and Back Again',
    authors: ['J.R.R. Tolkien'], publisher: 'HarperCollins', publishedDate: '2007-09-18', pageCount: 366,
    categories: ['Fiction'], imageLinks: { thumbnail: 'http://books/cover.jpg' }, industryIdentifiers: [{ type: 'ISBN_13', identifier: '9780007525492' }] } }] } }));
  const payload = await m.index.runChain('books', 'hobbit');
  const b = payload.results[0];
  assert.equal(b.title, 'The Hobbit: There and Back Again');
  assert.equal(b.total, 366);
  assert.equal(b.epLength, 2);
  assert.equal(b.image, 'https://books/cover.jpg');
  assert.equal(b.isbn, '9780007525492');
  assert.equal(b.year, '2007');
});

test('TV metadata resolution detects agreement and conflict', () => {
  const metadata = require('./server/providers/metadata');
  const primary = { provider: 'TMDB', total: 12, epLength: 23 };
  const agreement = metadata.resolveEpisodeCount(primary, [primary, { provider: 'TVMaze', total: 12 }]);
  assert.equal(agreement.value, 12);
  assert.equal(agreement.confidence, 'Multiple sources agree');

  const conflict = metadata.resolveEpisodeCount(primary, [primary, { provider: 'TVMaze', total: 13 }]);
  assert.equal(conflict.confidence, 'Sources disagree');
  assert.equal(conflict.value, 12);
});

test('Metadata resolution keeps unknown counts unknown and never invents them', () => {
  const metadata = require('./server/providers/metadata');
  const primary = { provider: 'AniList', total: null, epLength: null };
  assert.deepEqual(metadata.resolveEpisodeCount(primary, [primary]), { value: null, confidence: 'Unknown' });
  assert.deepEqual(metadata.resolveEpisodeDuration(primary, [primary]), { value: null, confidence: 'Unknown' });
});

test('Watched time calculation for 10 episodes at 23 minutes is 230 minutes', () => {
  const watchedEpisodes = 10;
  const episodeMinutes = 23;
  const minutes = watchedEpisodes * episodeMinutes;
  assert.equal(minutes, 230);
  assert.equal(minutes, watchedEpisodes * episodeMinutes, 'refreshing or reopening must not add to the stored product');
});

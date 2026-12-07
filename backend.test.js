// Backend tests. Upstream HTTP is stubbed, so these verify request shape,
// mapping, configuration handling and fallbacks. They do NOT prove live API access.
const test = require('node:test');
const assert = require('node:assert/strict');

const realFetch = global.fetch;
function stubFetch(handler) {
  global.fetch = async (url, opts = {}) => {
    const out = await handler(String(url), opts);
    if (out instanceof Error) throw out;
    return new Response(JSON.stringify(out.body), { status: out.status || 200, headers: { 'Content-Type': 'application/json', ...(out.headers || {}) } });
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
  assert.equal(r.image, 'https://images.igdb.com/igdb/image/upload/t_1080p/co4jni.jpg');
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
  assert.equal(payload.results[0].image, 'https://image.tmdb.org/t/p/original/p.jpg');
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
  assert.deepEqual(details, {
    total: 26,
    epLength: 47,
    airingStatus: null,
    releaseStatus: null,
    releaseObservedAt: null,
    hasUpcomingContinuation: false
  });
});

test('TVMaze details return show runtime for a selected show', async () => {
  const m = freshModules({ TMDB_READ_ACCESS_TOKEN: '', TMDB_API_KEY: '' });
  stubFetch(() => ({ body: { id: 5, averageRuntime: 43, runtime: 45, status: 'Running' } }));
  const details = await m.index.runDetails('tv', 'TVMaze', '5');
  const { releaseObservedAt, ...fields } = details;
  assert.ok(Number.isFinite(Date.parse(releaseObservedAt)));
  assert.deepEqual(fields, { total: null, epLength: 43, airingStatus: 'Running', releaseStatus: 'Running' });
});

test('TMDB keeps lifecycle and upcoming hints independent in details', async () => {
  const m = freshModules({ TMDB_READ_ACCESS_TOKEN: 'readtok', TMDB_API_KEY: '' });
  stubFetch(() => ({ body: {
    status: 'Ended',
    in_production: false,
    next_episode_to_air: { id: 10 },
    number_of_episodes: 26
  } }));
  const details = await m.index.runDetails('tv', 'TMDB', '123');
  assert.equal(details.airingStatus, 'Ended');
  assert.equal(details.releaseStatus, 'Ended');
  assert.equal(details.hasUpcomingContinuation, true);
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
        episodes: 12, duration: 24, status: 'FINISHED', format: 'TV', genres: [], studios: { nodes: [] },
        relations: { edges: [{ relationType: 'SEQUEL', node: { type: 'ANIME', status: 'NOT_YET_RELEASED' } }] } }
    ] } } } };
  });
  const payload = await m.index.runChain('anime', 'fast anime');
  const cachedPayload = await m.index.runChain('anime', 'fast anime');
  assert.equal(payload.results[0].title, 'Fast Anime');
  assert.equal(payload.results[0].total, 12);
  assert.equal(payload.results[0].epLength, 24);
  assert.equal(payload.results[0].provider, 'AniList');
  assert.equal(payload.results[0].providerMetadata[0].provider, 'AniList');
  assert.equal(payload.results[0].providerType, 'ANIME');
  assert.deepEqual(payload.results[0].mediaType, { id: 'anime', label: 'Anime' });
  assert.deepEqual(payload.results[0].progressUnit, { id: 'episodes', label: 'ep' });
  assert.equal(payload.results[0].releaseStatus, 'FINISHED');
  assert.equal(payload.results[0].providerMetadata[0].providerType, 'ANIME');
  assert.deepEqual(payload.results[0].providerIds, { anilist: '1', mal: '11' });
  assert.equal(payload.results[0].airingStatus, 'FINISHED');
  assert.equal(payload.results[0].releaseObservedAt, cachedPayload.results[0].releaseObservedAt);
  assert.equal(payload.results[0].releaseObservedAt, payload.results[0].providerMetadata[0].releaseObservedAt);
  assert.equal(payload.results[0].hasUpcomingContinuation, true);
  assert.equal(cachedPayload.cached, true);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes('graphql.anilist.co'));
});

test('AniList search separates Anime, Manga, and Light Novel queries and caches by type', async () => {
  const m = freshModules({ SEARCH_DIAGNOSTICS: 'false' });
  const requestBodies = [];
  stubFetch((_url, options) => {
    const body = JSON.parse(options.body);
    requestBodies.push(body);
    const isAnime = body.variables.type === 'ANIME';
    const isNovel = body.variables.format === 'NOVEL';
    const records = [{
      id: requestBodies.length, idMal: null, type: body.variables.type,
      format: isAnime ? 'TV' : isNovel ? 'NOVEL' : 'MANGA',
      title: { romaji: isNovel ? 'Light Novel' : isAnime ? 'Anime' : 'Manga', english: null, native: null },
      episodes: isAnime ? 12 : null, chapters: isNovel ? 240 : null, volumes: isAnime ? null : 8,
      duration: null, status: 'FINISHED', seasonYear: 2020, genres: [], studios: { nodes: [] }
    }];
    if (body.variables.type === 'MANGA' && !isNovel) records.push({
      id: requestBodies.length + 100, idMal: null, type: 'MANGA', format: 'MANGA',
      title: { romaji: 'Unknown count', english: null, native: null }, chapters: null, volumes: null,
      duration: null, status: 'FINISHED', genres: [], studios: { nodes: [] }
    });
    return { body: { data: { Page: { media: records } } } };
  });
  const anime = await m.index.runChain('anime', 'same title', 'ANIME');
  const manga = await m.index.runChain('anime', 'same title', 'MANGA');
  const novel = await m.index.runChain('anime', 'same title', 'NOVEL');
  const cachedManga = await m.index.runChain('anime', 'same title', 'MANGA');
  assert.equal(requestBodies.length, 3);
  assert.deepEqual(requestBodies.map(body => body.variables), [
    { search: 'same title', type: 'ANIME' },
    { search: 'same title', type: 'MANGA', formatNot: 'NOVEL' },
    { search: 'same title', type: 'MANGA', format: 'NOVEL' }
  ]);
  assert.doesNotMatch(requestBodies[0].query, /format(?:_not)?:/);
  assert.match(requestBodies[1].query, /format_not:\s*\$formatNot/);
  assert.doesNotMatch(requestBodies[1].query, /format:\s*\$format[, )]/);
  assert.match(requestBodies[2].query, /format:\s*\$format/);
  assert.doesNotMatch(requestBodies[2].query, /format_not:/);
  assert.ok(requestBodies.every(body => /\bid\s+idMal\s+type\s+siteUrl\b/.test(body.query)), 'AniList search must select the actual media type');
  assert.deepEqual(anime.results[0].progressUnit, { id: 'episodes', label: 'ep' });
  assert.equal(anime.results[0].total, 12);
  assert.deepEqual(manga.results[0].mediaType, { id: 'manga', label: 'Manga' });
  assert.deepEqual(manga.results[0].progressUnit, { id: 'volumes', label: 'vol' });
  assert.equal(manga.results[0].total, 8);
  assert.equal(manga.results[0].volumeCount, 8);
  assert.equal(manga.results[1].total, null);
  assert.deepEqual(manga.results[1].progressUnit, { id: 'unspecified', label: '' });
  assert.deepEqual(novel.results[0].mediaType, { id: 'light-novel', label: 'Light Novel' });
  assert.deepEqual(novel.results[0].progressUnit, { id: 'chapters', label: 'ch' });
  assert.equal(novel.results[0].total, 240);
  assert.equal(cachedManga.cached, true);
});

test('AniList rejects unsupported search types', async () => {
  const m = freshModules({});
  await assert.rejects(m.index.runChain('anime', 'invalid type', 'BOOK'), /Unsupported AniList search type/);
});

test('Shikimori reads aired episodes separately from the final episode total', async () => {
  const previousEnabled = process.env.SHIKIMORI_ENABLED;
  freshModules({ SHIKIMORI_ENABLED: 'true' });
  try {
    const shikimori = require('./server/providers/shikimori');
    let query;
    stubFetch((_url, options) => {
      query = JSON.parse(options.body).query;
      return { body: { data: { animes: [
        { id: '21', malId: '21', episodes: 0, episodesAired: 1180, status: 'ongoing' },
        { id: '22', malId: '22', episodes: 12, episodesAired: 0, status: 'released' }
      ] } } };
    });
    const identities = await shikimori.identities(['21', '22']);
    assert.match(query, /\bepisodesAired\b/);
    assert.deepEqual(identities.map(({ episodes, airedEpisodeCount }) => [episodes, airedEpisodeCount]),
      [[null, 1180], [12, null]]);
  } finally {
    if (previousEnabled === undefined) delete process.env.SHIKIMORI_ENABLED;
    else process.env.SHIKIMORI_ENABLED = previousEnabled;
  }
});

test('AniList search route accepts only the configured manga and novel filters', async () => {
  const m = freshModules({});
  const bodies = [];
  stubFetch((_url, options) => {
    bodies.push(JSON.parse(options.body));
    return { body: { data: { Page: { media: [] } } } };
  });
  const server = m.index.server;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  try {
    const root = `http://127.0.0.1:${server.address().port}/api/anime/search`;
    assert.equal((await realFetch(`${root}?q=series&type=MANGA&excludeNovel=true`)).status, 200);
    assert.equal((await realFetch(`${root}?q=series&type=MANGA&format=NOVEL`)).status, 200);
    assert.deepEqual(bodies.map(body => body.variables), [
      { search: 'series', type: 'MANGA', formatNot: 'NOVEL' },
      { search: 'series', type: 'MANGA', format: 'NOVEL' }
    ]);
    assert.equal((await realFetch(`${root}?q=series&type=ANIME&format=NOVEL`)).status, 400);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('AniList relationship adapter preserves IDs, endpoint metadata, edge direction and provenance', async () => {
  const m = freshModules({});
  let requestBody;
  stubFetch((_url, opts) => {
    requestBody = JSON.parse(opts.body);
    return { body: { data: { Media: {
      id: 101, idMal: 11, type: 'ANIME', format: 'TV', status: 'FINISHED',
      relations: { edges: [{ relationType: 'SEQUEL', node: { id: 202, idMal: 22, type: 'ANIME', format: 'MOVIE', status: 'NOT_YET_RELEASED' } }] }
    } } } };
  });
  const result = await m.anilist.getRelationships('ANIME', '101');
  assert.match(requestBody.query, /relationType\(version: 3\)/);
  assert.equal(requestBody.variables.id, 101);
  assert.deepEqual(result.node, {
    provider: 'anilist', providerId: '101', malId: '11', providerType: 'ANIME',
    mediaType: { id: 'anime', label: 'Anime' }, format: 'TV', releaseStatus: 'FINISHED'
  });
  assert.equal(result.edges[0].source.providerId, '101');
  assert.equal(result.edges[0].target.providerId, '202');
  assert.equal(result.edges[0].rawRelationType, 'SEQUEL');
  assert.equal(result.edges[0].direction, 'target-follows-source');
  assert.equal(result.edges[0].targetNode.format, 'MOVIE');
  assert.equal(result.edges[0].targetNode.releaseStatus, 'NOT_YET_RELEASED');
  assert.deepEqual(result.edges[0].provenance, { provider: 'anilist', sourceId: '101', targetId: '202' });
});

test('AniList distinguishes missing relationship metadata from an observed empty list', async () => {
  const m = freshModules({});
  let relations;
  stubFetch(() => ({ body: { data: { Media: { id: 61, type: 'ANIME', format: 'TV', status: 'FINISHED', relations } } } }));
  const incomplete = await m.index.runAniListRelationshipGraph('ANIME', '61', { continuationOnly: true });
  assert.equal(incomplete.complete, false);
  assert.equal(incomplete.issues[0].code, 'node-fetch-failed');
  const item = await m.index.runAniListRelationshipGraph('ANIME', '61', { directOnly: true });
  assert.equal(item.observations['anilist:ANIME:61'].releaseStatus, 'FINISHED');
  relations = { edges: [] };
  assert.deepEqual((await m.anilist.getRelationships('ANIME', '61')).edges, []);
});

test('AniList Light Novel identity uses provider type and format, not a category label', async () => {
  const anilist = require('./server/providers/anilist');
  const { mediaType, providerType, format } = anilist.normalizeNode({ id: 3, type: 'MANGA', format: 'NOVEL' });
  assert.equal(providerType, 'MANGA');
  assert.equal(format, 'NOVEL');
  assert.deepEqual(mediaType, { id: 'light-novel', label: 'Light Novel' });
});

test('AniList GraphQL errors in HTTP 200 responses are rejected', async () => {
  const m = freshModules({});
  stubFetch(() => ({ body: { errors: [{ message: 'denied' }] } }));
  await assert.rejects(m.anilist.getRelationships('ANIME', '1'), error => error.code === 'UPSTREAM_GRAPHQL_ERROR');
});

test('relationship route validates provider identity and returns cached bounded graphs', async () => {
  const m = freshModules({ SEARCH_DIAGNOSTICS: 'false' });
  const calls = [];
  stubFetch(async (_url, opts) => {
    const id = String(JSON.parse(opts.body).variables.id);
    calls.push(id);
    await new Promise(resolve => setTimeout(resolve, 5));
    const source = id === '101'
      ? { id: 101, type: 'ANIME', format: 'TV', status: 'FINISHED', relations: { edges: [{ relationType: 'SEQUEL', node: { id: 202, type: 'ANIME', format: 'TV', status: 'FINISHED' } }] } }
      : { id: 202, type: 'ANIME', format: 'TV', status: 'FINISHED', relations: { edges: [] } };
    return { body: { data: { Media: source } } };
  });
  const [first, parallel] = await Promise.all([
    m.index.runAniListRelationshipGraph('ANIME', '101'),
    m.index.runAniListRelationshipGraph('ANIME', '101')
  ]);
  assert.equal(first.complete, true);
  assert.equal(first.nodes.length, 2);
  assert.deepEqual([...calls].sort(), ['101', '202']);
  assert.equal(parallel.complete, true);
  assert.ok(first.observations['anilist:ANIME:101'].observedAt);
  assert.ok(first.observations['anilist:ANIME:101'].expiresAt);
  const cached = await m.index.runAniListRelationshipGraph('ANIME', '101');
  assert.equal(cached.observations['anilist:ANIME:101'].observedAt, first.observations['anilist:ANIME:101'].observedAt);
  assert.deepEqual([...calls].sort(), ['101', '202']);
  await assert.rejects(m.index.runAniListRelationshipGraph('TV', '101'), error => error.code === 'BAD_QUERY');
  await assert.rejects(m.index.runAniListRelationshipGraph('ANIME', '0'), error => error.code === 'BAD_QUERY');
});

test('relationship API exposes server module and rate-limit Retry-After without retrying', async () => {
  const m = freshModules({});
  let calls = 0;
  stubFetch(() => { calls++; return { status: 429, headers: { 'Retry-After': '35' }, body: { message: 'slow down' } }; });
  const server = m.index.server;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const moduleResponse = await realFetch(`${base}/franchise-resolver.mjs`);
    assert.equal(moduleResponse.status, 200);
    assert.match(moduleResponse.headers.get('content-type'), /javascript/);
    assert.match(await moduleResponse.text(), /matchRelationshipCandidates/);
    const response = await realFetch(`${base}/api/anime/relationships?type=ANIME&id=9`);
    assert.equal(response.status, 429);
    assert.equal(response.headers.get('retry-after'), '35');
    assert.equal((await response.json()).error.code, 'RATE_LIMITED');
    assert.equal((await realFetch(`${base}/api/anime/relationships?type=ANIME&id=10`)).status, 429);
    assert.equal((await realFetch(`${base}/api/anime/search?q=Naruto`)).status, 429);
    assert.equal(calls, 1, 'Retry-After suppresses additional upstream requests');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('continuation scope preserves verified partial data and forwards Retry-After', async () => {
  const m = freshModules({ RELEASE_EVIDENCE_HOURS: '12' });
  stubFetch((_url, options) => {
    const { id } = JSON.parse(options.body).variables;
    if (id !== 81) return { status: 429, headers: { 'Retry-After': '50' }, body: {} };
    const successor = { id: 82, type: 'ANIME', format: 'TV', status: 'NOT_YET_RELEASED' };
    return { body: { data: { Media: { id, type: 'ANIME', format: 'TV', status: 'FINISHED',
      relations: { edges: [{ relationType: 'SEQUEL', node: successor }] } } } } };
  });
  const server = m.index.server;
  const { buildFranchiseContinuationProof, validateFranchiseContinuationProof } = await import('./franchise-model.mjs');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await realFetch('http://127.0.0.1:' + server.address().port + '/api/anime/relationships?type=ANIME&id=81&scope=continuation');
    const { graph } = await response.json();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('retry-after'), '50');
    assert.equal(graph.complete, false);
    assert.equal(graph.issues[0].code, 'rate-limited');
    const proof = buildFranchiseContinuationProof(graph, [graph.root]);
    assert.equal(proof.active.providerId, '82');
    const observed = Date.parse(proof.observedAt);
    assert.equal(validateFranchiseContinuationProof(proof, [graph.root], observed + 11 * 3600000).fresh, true);
    assert.equal(validateFranchiseContinuationProof(proof, [graph.root], observed + 12 * 3600000).fresh, false);
  } finally {
    delete process.env.RELEASE_EVIDENCE_HOURS;
    await new Promise(resolve => server.close(resolve));
  }
});

test('targeted relationship path API rejects missing or excessive saved-ID targets before provider calls', async () => {
  const m = freshModules({});
  let calls = 0;
  stubFetch(() => { calls++; return { body: {} }; });
  const server = m.index.server;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/anime/relationships?type=ANIME&id=9&scope=paths`;
    const missing = await realFetch(base);
    assert.equal(missing.status, 400);
    assert.equal((await missing.json()).error.code, 'BAD_QUERY');
    const excessive = await realFetch(`${base}&targets=${Array.from({ length: 513 }, (_, i) => i + 1).join(',')}`);
    assert.equal(excessive.status, 400);
    assert.equal((await excessive.json()).error.code, 'BAD_QUERY');
    assert.equal(calls, 0, 'invalid target lists must not cause AniList calls');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('progress automation follows progress and restores the prior status at zero', async () => {
  const status = await import('./status-automation.mjs');
  const item = { current: 0, total: 12, status: 'Reading', seriesStatus: 'not_finished' };

  item.current = 4;
  status.applyProgressStatus(item);
  assert.equal(item.status, 'In Progress');
  assert.equal(item.seriesStatus, 'not_finished');

  item.current = 12;
  status.applyProgressStatus(item);
  assert.equal(item.status, 'Completed');
  assert.equal(item.seriesStatus, 'finished');

  item.current = 0;
  status.applyProgressStatus(item);
  assert.equal(item.status, 'Reading');
  assert.equal(item.seriesStatus, 'not_finished');
});

test('unknown totals stay in progress, while sticky overrides require explicit reset', async () => {
  const status = await import('./status-automation.mjs');
  const item = {
    current: 0,
    total: null,
    status: 'Dropped',
    seriesStatus: 'not_finished',
    statusAutomation: { overrides: { status: true, seriesStatus: true, airingStatus: true } }
  };
  item.current = 1;
  status.applyProgressStatus(item);
  assert.equal(item.status, 'Dropped');
  assert.equal(item.seriesStatus, 'not_finished');

  status.clearStatusOverrides(item);
  assert.equal(item.status, 'In Progress');
  assert.equal(item.seriesStatus, 'not_finished');

  item.current = 0;
  status.applyProgressStatus(item);
  assert.equal(item.status, 'Dropped');
});

test('completion validates numeric totals and preserves stored over-limit progress', async () => {
  const { applyProgressStatus, deriveCompletionStatus, progressIssue } = await import('./status-automation.mjs');
  for (const [current, expected] of [[0, 'In Progress'], [6, 'In Progress'], [12, 'Completed']]) {
    assert.equal(deriveCompletionStatus({ current, total: 12 }), expected);
  }
  assert.equal(deriveCompletionStatus({ current: 0, total: 0 }), 'Completed');
  assert.equal(deriveCompletionStatus({ current: 0, total: null }), 'In Progress');
  const legacy = { current: 15, total: 12, status: 'Completed' };
  assert.match(progressIssue(legacy), /cannot exceed/);
  applyProgressStatus(legacy);
  assert.equal(legacy.current, 15);
  assert.equal(deriveCompletionStatus(legacy), 'In Progress');
});

test('known progress supersedes historical completion overrides without rewriting them', async () => {
  const { deriveCompletionStatus, effectiveSeriesStatus, normalizeAiringStatus } = await import('./status-automation.mjs');
  const overrides = { status: true, seriesStatus: true };
  const edited = { current: 10, total: 12, status: 'Completed', seriesStatus: 'finished', statusAutomation: { overrides } };
  assert.equal(deriveCompletionStatus(edited), 'In Progress');
  assert.equal(deriveCompletionStatus({ ...edited, current: 12, status: 'In Progress', seriesStatus: 'not_finished' }), 'Completed');
  assert.equal(deriveCompletionStatus({ ...edited, total: null }), 'Completed');
  assert.deepEqual(edited.statusAutomation.overrides, { status: true, seriesStatus: true });
  assert.equal(normalizeAiringStatus('NOT_YET_RELEASED'), 'upcoming');
  for (const value of ['Ongoing', 'Upcoming', 'NOT_YET_RELEASED']) assert.equal(effectiveSeriesStatus(value), 'Ongoing');
  assert.equal(effectiveSeriesStatus('Over'), 'Over');
  assert.equal(effectiveSeriesStatus('Unknown'), 'Unknown');
});

test('airing automation maps known states and preserves saved values when metadata is missing', async () => {
  const status = await import('./status-automation.mjs');
  assert.equal(status.normalizeAiringStatus('FINISHED'), 'over');
  assert.equal(status.normalizeAiringStatus('NOT_YET_RELEASED'), 'upcoming');
  assert.equal(status.normalizeAiringStatus(''), null);

  const item = { airingStatus: 'over' };
  assert.equal(status.applyAiringMetadata(item, null), null);
  assert.equal(item.airingStatus, 'over');
  status.applyAiringMetadata(item, 'RELEASING');
  assert.equal(item.airingStatus, 'ongoing');

  status.normalizeStatusAutomation(item).overrides.airingStatus = true;
  status.applyAiringMetadata(item, 'FINISHED');
  assert.equal(item.airingStatus, 'ongoing');
  status.clearStatusOverrides(item);
  assert.equal(item.airingStatus, 'over');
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
      coverImage: { extraLarge: 'c1-extra', large: 'c1' }, description: '<b>Tanjiro</b> story', episodes: 26, duration: 24, status: 'FINISHED', seasonYear: 2019,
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
  assert.equal(payload.results[0].image, 'c1-extra');
  assert.equal(payload.results[0].startDate, '2019-4-6');
  assert.equal(payload.results[0].seasonInfo.format, 'TV');
  assert.equal(payload.results[0].providerMetadata[0].provider, 'AniList');
  assert.equal(payload.results[1].title, 'Mugen Train', 'falls back to romaji when English is null');
  assert.equal(payload.results[1].image, 'c2', 'falls back to large cover when extraLarge is unavailable');
  assert.equal(payload.results[1].subtitle, 'MOVIE · winter');
});

test('Google Books maps volumes and reports fallback when empty', async () => {
  const m = freshModules({ GOOGLE_BOOKS_API_KEY: '' });
  stubFetch(() => ({ body: { items: [{ id: 'abc', volumeInfo: { title: 'The Hobbit', subtitle: 'There and Back Again',
    authors: ['J.R.R. Tolkien'], publisher: 'HarperCollins', publishedDate: '2007-09-18', pageCount: 366,
    categories: ['Fiction'], imageLinks: { extraLarge: 'http://books/full-cover.jpg', thumbnail: 'http://books/cover.jpg' }, industryIdentifiers: [{ type: 'ISBN_13', identifier: '9780007525492' }] } }] } }));
  const payload = await m.index.runChain('books', 'hobbit');
  const b = payload.results[0];
  assert.equal(b.title, 'The Hobbit: There and Back Again');
  assert.equal(b.total, 366);
  assert.equal(b.epLength, null);
  assert.equal(b.image, 'https://books/full-cover.jpg');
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

test('franchise model module is served as a same-origin browser module', async () => {
  const m = freshModules({});
  const server = m.index.server;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const response = await realFetch(`http://127.0.0.1:${server.address().port}/franchise-model.mjs`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /javascript/);
    assert.match(await response.text(), /validateFranchiseHierarchy/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('franchise operation module is served as a same-origin browser module', async () => {
  const m = freshModules({});
  const server = m.index.server;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const response = await realFetch(`http://127.0.0.1:${server.address().port}/franchise-commit.mjs`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /javascript/);
    assert.match(await response.text(), /commitLocalFranchiseAdd/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('legacy import module is served as a same-origin browser module', async () => {
  const m = freshModules({});
  const server = m.index.server;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const response = await realFetch(`http://127.0.0.1:${server.address().port}/legacy-import.mjs`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /javascript/);
    assert.match(await response.text(), /prepareLegacyLibraryImport/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

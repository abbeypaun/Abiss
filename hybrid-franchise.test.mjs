import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { animeFranchiseIdentity, animeFranchiseScope, deriveFranchiseOfficialStatus, inventoryStatusEvidence } from './franchise-model.mjs';
import { matchAnimeFranchise, reconcileAnimeMatches } from './franchise-resolver.mjs';

const require = createRequire(import.meta.url);
const stamp = new Date(Date.now() - 1000).toISOString();
const raw = (id, fields = {}) => ({ id: String(id), malId: String(id), franchise: 'fixture', kind: 'tv', status: 'released', episodes: 12, related: [], ...fields });
function adapter(t, respond, virtualTime = true) {
  for (const name of ['./server/providers/shikimori', './server/cache']) delete require.cache[require.resolve(name)];
  const settings = require('./server/config').shikimori, enabled = settings.enabled;
  settings.enabled = true;
  t.after(() => { settings.enabled = enabled; });
  let now = Date.now();
  if (virtualTime) t.mock.method(Date, 'now', () => now);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const { query, variables } = JSON.parse(opts.body);
    assert.ok(opts.headers['User-Agent']);
    assert.equal(opts.headers.Authorization, undefined);
    calls.push({ query, variables, at: Date.now() });
    if (virtualTime) now += 810;
    const value = respond(variables, calls.length);
    return value instanceof Response ? value : Response.json({ data: { animes: value } });
  });
  return { ...require('./server/providers/shikimori'), calls, advance: ms => { now += ms; } };
}
const row = (id, fields = {}) => ({ provider: 'shikimori', mediaType: 'anime', malId: String(id), providerId: String(id),
  franchiseKey: 'fixture', status: 'released', format: 'tv', observedAt: stamp, continuations: [], ...fields });
const item = (id, fields = {}) => ({ id: 'item-' + id, category: 'Anime', title: 'Identical title', providerType: 'ANIME',
  providerIds: { mal: String(id) }, shikimoriIdentity: row(id), ...fields });
const inventory = (members, fields = {}) => ({ provider: 'shikimori', mediaType: 'anime', identity: row(1), franchiseKey: 'fixture',
  members, observedAt: stamp, inventoryComplete: true, issues: [], ...fields });

test('batch identity shares an in-flight lookup and pages only on demand; rate pacing applies across operations', async t => {
  const api = adapter(t, vars => vars.ids ? vars.ids.split(',').map(id => raw(id)) : [raw(1), raw(2)], false);
  const [a, b] = await Promise.all([api.identities([2, 1]), api.identities([1, 2])]);
  assert.deepEqual(a, b);
  assert.equal(api.calls.length, 1);
  assert.equal(a[0].malId, '1');
  const results = await Promise.all([api.inventory(1), api.inventory(2)]);
  assert.ok(results.every(data => data.inventoryComplete));
  assert.equal(results[1].identity.malId, '2');
  await api.inventory(1);
  assert.equal(api.calls.length, 2);
  assert.ok(api.calls[1].at - api.calls[0].at >= 790);
});

test('missing key, missing root, invalid identity and malformed GraphQL cannot establish terminal status', async t => {
  for (const [label, respond, check] of [
    ['mismatched MAL', () => [raw(1, { malId: '12' })], api => assert.rejects(api.identities([1]), /identity/)],
    ['missing key', () => [raw(1, { franchise: null })], api => assert.rejects(api.inventory(1), /No verified/)],
    ['missing root', vars => vars.ids ? [raw(1)] : [raw(2)], async api => assert.deepEqual((await api.inventory(1)).issues, ['ROOT_MISSING'])],
    ['GraphQL errors over HTTP 200', () => Response.json({ data: { animes: [] }, errors: [{ message: 'invalid' }] }),
      api => assert.rejects(api.identities([1]), { code: 'UPSTREAM_GRAPHQL_ERROR' })],
    ['malformed response', () => Response.json({ data: {} }), api => assert.rejects(api.identities([1]), /Invalid anime page/)],
    ['empty result', () => [], async api => assert.deepEqual(await api.identities([1]), [])],
    ['Retry-After', () => new Response('', { status: 429, headers: { 'Retry-After': '60' } }), async api => {
      await assert.rejects(api.identities([1]), { status: 429, retryAfter: '60' });
      await assert.rejects(api.identities([2]), { status: 429 });
      assert.equal(api.calls.length, 1);
    }]
  ]) await t.test(label, async sub => check(adapter(sub, respond)));
});

test('provider failures enforce exponential retry backoff', async t => {
  const api = adapter(t, () => new Response('unavailable', { status: 503 }));
  await assert.rejects(api.identities([1]), { status: 502, code: 'UPSTREAM_HTTP_ERROR' });
  api.advance(4999);
  await assert.rejects(api.identities([2]), { status: 429, code: 'RATE_LIMITED' });
  api.advance(1);
  await assert.rejects(api.identities([2]), { status: 502, code: 'UPSTREAM_HTTP_ERROR' });
  api.advance(9999);
  await assert.rejects(api.identities([3]), { status: 429, code: 'RATE_LIMITED' });
  api.advance(1);
  await assert.rejects(api.identities([3]), { status: 502, code: 'UPSTREAM_HTTP_ERROR' });
  assert.equal(api.calls.length, 3);
});

test('stable bounded inventory keeps only validated pages and accepts positive evidence on partial coverage', async t => {
  const page = Array.from({ length: 50 }, (_, i) => raw(i + 1, i ? {} : { status: 'ongoing' }));
  for (const [label, last, expected, positive] of [
    ['short final page', [raw(51)], null, true], ['exact page boundary', [], null, true],
    ['overlap', [raw(50)], 'INVALID_RESPONSE', false],
    ['mixed franchise', [raw(51, { franchise: 'other' })], 'INVALID_RESPONSE', false],
    ['duplicate MAL', [raw(51, { malId: '1' })], 'INVALID_RESPONSE', false],
    ['late outage', new Response('unavailable', { status: 503 }), 'UPSTREAM_HTTP_ERROR', true]
  ]) await t.test(label, async sub => {
    const api = adapter(sub, vars => vars.ids ? [raw(1)] : vars.page === 1 ? page : last);
    const data = await api.inventory(1);
    assert.equal(data.inventoryComplete, expected === null);
    assert.deepEqual(data.issues, expected ? [expected] : []);
    assert.equal(inventoryStatusEvidence(data)?.status, positive ? 'Ongoing' : undefined);
  });
  await t.test('twelve full pages are incomplete', async sub => {
    const api = adapter(sub, vars => vars.ids ? [raw(1)] : Array.from({ length: 50 }, (_, i) => raw(50 * (vars.page - 1) + i + 1)));
    const data = await api.inventory(1);
    assert.equal(data.inventoryComplete, false);
    assert.deepEqual(data.issues, ['PAGE_LIMIT']);
    assert.equal(inventoryStatusEvidence(data), null);
    assert.equal(api.calls.length, 13);
  });
});

test('status policy distinguishes auxiliary, promotional and linked continuations across media types', () => {
  for (const format of ['cm', 'pv', 'music']) {
    assert.equal(inventoryStatusEvidence(inventory([row(1), row(2, { format, status: 'anons', continuations: ['1'] })])).status, 'Over');
  }
  for (const format of ['movie', 'ova', 'ona', 'special', 'tv_special', null]) {
    const future = row(2, { format, status: 'anons' });
    assert.equal(inventoryStatusEvidence(inventory([row(1), future])), null);
    assert.equal(inventoryStatusEvidence(inventory([row(1, { continuations: ['2'] }), future])).status, 'Ongoing');
    assert.equal(inventoryStatusEvidence(inventory([row(1), { ...future, status: 'released' }])).status, 'Over');
  }
  for (const status of ['cancelled', 'unknown', null]) assert.equal(inventoryStatusEvidence(inventory([row(1, { status })])), null);
  assert.equal(inventoryStatusEvidence(inventory([])), null);
  assert.equal(inventoryStatusEvidence(inventory([row(1, { mediaType: 'manga', status: 'ongoing' })])), null);
  assert.equal(inventoryStatusEvidence(inventory([row(1)], { inventoryComplete: false })), null);
  assert.equal(inventoryStatusEvidence(inventory([row(1, { format: 'cm' })])), null);
});

test('both verified statuses survive reload and refresh eligibility, respect manual mode and require applicable identity', () => {
  for (const status of ['ongoing', 'released']) {
    const evidence = inventoryStatusEvidence(inventory([row(1, { status })]));
    const later = Date.parse(stamp) + 2 * 86400000;
    const record = JSON.parse(JSON.stringify({ inventoryEvidence: evidence, statusRefresh: { outcome: 'unavailable' } }));
    const automatic = deriveFranchiseOfficialStatus(record, [], later, row(1));
    assert.equal(automatic.status, status === 'ongoing' ? 'Ongoing' : 'Over');
    assert.equal(automatic.fresh, false);
    assert.equal(deriveFranchiseOfficialStatus({ ...record, officialStatusOverride: 'Over' }, [], later, row(1)).source, 'manual');
    assert.equal(deriveFranchiseOfficialStatus(record, [], later, row(1, { franchiseKey: 'other' })).status, 'Unknown');
  }
  assert.equal(animeFranchiseScope([item(1), item(2)])?.franchiseKey, 'fixture');
  assert.equal(animeFranchiseScope([item(1), item(2, { shikimoriIdentity: row(2, { franchiseKey: 'other' }) })]), null);
  assert.equal(animeFranchiseIdentity(item(1, { providerIds: {mal:'2'} })), null);
  assert.equal(animeFranchiseIdentity(item(1, { providerType:'MANGA' })), null);
});

test('franchise match resolves a child to its destination parent and detects split groups, unresolved anchors and conflicting keys', () => {
  const ref = { scope: 'library', containerId: 'primary', itemId: 'item-1' };
  const parent = item(1, { franchise: { role: 'parent', groupId: 'abiss-group' } });
  const child = item(2, { franchise: { role: 'child', groupId: 'abiss-group', parentRef: ref } });
  const match = rows => matchAnimeFranchise(item(3), [{scope:'library',containerId:'primary',items:rows}],
    ({item}) => !item.groupingIndependent && (item.targetListId || 'Anime') === 'Anime');
  const one = match([parent, child, item(4, {targetListId:'other'}), item(5,{groupingIndependent:true})]);
  assert.equal(one.status, 'candidate');
  assert.deepEqual(one.candidates[0].ref, ref);
  assert.equal(one.candidates[0].matchedRefs.length, 2);
  assert.equal(match([parent, child, item(4)]).status, 'ambiguous');
  assert.equal(match([parent, child, item(4, {shikimoriIdentity:null})]).status, 'candidate');
  assert.equal(match([parent, {...child,shikimoriIdentity:row(2,{franchiseKey:'different'})}]).verifiedChoices,false);
  assert.equal(match([parent, {...child, providerIds:{mal:'1'}, shikimoriIdentity:row(1)}]).verifiedChoices,false);
  assert.equal(match([parent, item(4, { providerIds: { mal: '1' }, shikimoriIdentity: null })]).verifiedChoices, false);
  const mangaParent = { ...parent, providerType: 'MANGA', mediaType: { id: 'manga' }, shikimoriIdentity: null };
  assert.equal(match([mangaParent, child]).verifiedChoices, false);
});

test('an optional AniList mapping outage leaves exact MAL lookups usable and concurrent mapping requests shared', async t => {
  const { server } = require('./server/index');
  const shikimori = require('./server/providers/shikimori');
  const anilist = require('./server/providers/anilist');
  t.mock.method(shikimori, 'requireEnabled', () => {});
  t.mock.method(shikimori, 'identities', async ids => ids.map(id => row(id)));
  let calls = 0;
  t.mock.method(anilist, 'animeMalMappings', async () => {
    calls++;
    await new Promise(resolve => setTimeout(resolve, 30));
    throw Object.assign(new Error('Fixture mapping outage'), { status: 503, code: 'UPSTREAM_ERROR' });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const url = 'http://127.0.0.1:' + server.address().port + '/api/anime/franchise-identities?anilistIds=921';
  const results = await Promise.all(['901', '902'].map(async mal => (await fetch(url + '&malIds=' + mal)).json()));
  assert.deepEqual(results.map(result => result.identities?.map(id => id.malId)), [['901'], ['902']]);
  assert.ok(results.every(result => !result.mappings.length && result.warnings.length));
  assert.equal(calls, 1);
  assert.equal((await fetch(url)).status, 503);
});

test('identity validation accepts a small clock difference and numeric IDs, and rejects a conflicting crosswalk', () => {
  const base = item(11, { providerIds: { anilist: '91', mal: '11' } });
  const identity = fields => animeFranchiseIdentity({ ...base, shikimoriIdentity: { ...base.shikimoriIdentity, ...fields } });
  assert.equal(identity({ providerId: 11, malId: 11, anilistId: 91, observedAt: new Date(Date.now() + 1000).toISOString() }).malId, '11');
  assert.equal(identity({ airedEpisodeCount: 1180 }).airedEpisodeCount, 1180);
  assert.equal(identity({ airedEpisodeCount: null }).franchiseKey, 'fixture');
  for (const fields of [{ anilistId: 12 }, { malId: ['11'] }, { observedAt: 'invalid' },
    { observedAt: new Date(Date.now() + 120000).toISOString() }, { franchiseKey: '<unverified>' },
    { airedEpisodeCount: 0 }, { airedEpisodeCount: 1.5 }]) assert.equal(identity(fields), null);
});

test('hybrid decisions keep membership during a graph outage and refuse a conflicting relationship or broken hierarchy', () => {
  const selected = item(3), ref = { scope: 'library', containerId: 'primary', itemId: 'item-2' };
  const related = { ref, matchedRefs: [ref], evidence: [] };
  const graph = { status: 'candidate', complete: true, candidates: [related], issues: [], confirmationCandidates: [] };
  function decide(rows, secondary) {
    const containers = [{ scope: 'library', containerId: 'primary', items: rows }];
    return reconcileAnimeMatches(selected, matchAnimeFranchise(selected, containers, () => true), secondary, containers);
  }
  assert.equal(decide([item(1)], { ...graph, candidates: [], complete: false, issues: [{ code: 'node-fetch-failed' }] }).status, 'candidate');
  assert.equal(decide([item(1), item(2, { shikimoriIdentity: null })], graph).status, 'ambiguous');
  const conflict = decide([item(1), item(2, { shikimoriIdentity: row(2, { franchiseKey: 'another' }) })], graph);
  assert.equal(conflict.status, 'incomplete');
  assert.equal(conflict.verifiedChoices, false);
  assert.ok(conflict.issues.some(issue => issue.code === 'relationship-conflict'));
  const invalid = decide([item(1, { franchise: { role: 'child', groupId: 'missing' } })], graph);
  assert.equal(invalid.verifiedChoices, false);
  assert.ok(invalid.issues.some(issue => issue.code === 'invalid-parent-reference'));
  assert.equal(decide([item(2, { shikimoriIdentity: null })], graph), graph);
});

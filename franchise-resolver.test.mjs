import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createEntryRef } from './franchise-model.mjs';
import { matchRelationshipCandidates, resolveRelationshipGraph } from './franchise-resolver.mjs';

const require = createRequire(import.meta.url);

const node = (providerId, providerType = 'ANIME', extra = {}) => ({
  provider: 'anilist', providerId: String(providerId), providerType, format: 'TV', releaseStatus: 'FINISHED', ...extra
});

function edge(source, target, rawRelationType = 'SEQUEL', policy = 'automatic', direction = 'target-follows-source') {
  return {
    source, target, sourceNode: source, targetNode: target,
    rawRelationType, relationVersion: 3, kind: rawRelationType.toLowerCase(), direction, policy,
    provenance: { provider: 'anilist', sourceId: source.providerId, targetId: target.providerId }
  };
}

const library = items => [{ scope: 'library', containerId: 'primary', items }];
const parent = (id, groupId) => ({ id, title: `Franchise ${id}`, franchise: { role: 'parent', groupId, parentRef: null } });
const child = (id, groupId, parentRef, identities = {}) => ({
  id, title: `Entry ${id}`, franchise: { role: 'child', groupId, parentRef }, ...identities
});

test('resolves a bounded multi-season chain and leaves absent intermediate items uncreated', async () => {
  const s1 = node(1), s2 = node(2), s3 = node(3);
  const graphData = new Map([
    ['1', { node: s1, edges: [edge(s1, s2)] }],
    ['2', { node: s2, edges: [edge(s2, s3), edge(s2, s1, 'PREQUEL', 'automatic', 'target-precedes-source')] }],
    ['3', { node: s3, edges: [edge(s3, s2, 'PREQUEL', 'automatic', 'target-precedes-source')] }]
  ]);
  const graph = await resolveRelationshipGraph(s3, async (_type, id) => graphData.get(id));
  assert.equal(graph.complete, true);
  assert.deepEqual(graph.nodes.map(item => item.providerId).sort(), ['1', '2', '3']);
  const existing = [{ id: 'existing-s1', title: 'Season 1', provider: 'AniList', externalId: '1' }];
  const matches = matchRelationshipCandidates(graph, library(existing));
  assert.equal(matches.status, 'candidate');
  assert.equal(matches.candidates[0].ref.itemId, 'existing-s1');
  assert.equal(existing.length, 1, 'missing intermediate season is not added to the library');
});

test('direct relationship resolution stops after one provider request and can confirm an exact saved sequel', async () => {
  const selected = node(2), saved = node(1), unrelated = node(3);
  const fetched = [];
  const graph = await resolveRelationshipGraph(selected, async (_type, id) => {
    fetched.push(id);
    if (id === '2') return { node: selected, edges: [edge(selected, saved, 'PREQUEL', 'automatic', 'target-precedes-source')] };
    throw new Error('direct resolution must not traverse unrelated relationships');
  }, { directOnly: true, maxRequests: 1, concurrency: 1 });
  assert.deepEqual(fetched, ['2']);
  assert.equal(graph.resolutionScope, 'direct');
  assert.equal(graph.complete, true);
  assert.equal(graph.limits.requests, 1);
  assert.deepEqual(graph.nodes.map(item => item.providerId), ['2', '1']);
  const matches = matchRelationshipCandidates(graph, library([
    { id: 'existing-season-1', title: 'Season 1', providerIds: { anilist: '1' } },
    { id: 'unrelated-entry', title: 'Unrelated', providerIds: { anilist: unrelated.providerId } }
  ]));
  assert.equal(matches.status, 'candidate');
  assert.equal(matches.candidates[0].ref.itemId, 'existing-season-1');
  assert.equal(matches.candidates[0].evidence[0].relationshipPath.length, 1);
});

test('a direct lookup validates the returned relationships without spending traversal budget', async () => {
  const root = node(31), sequel = node(32);
  const graph = await resolveRelationshipGraph(root, async () => ({ node: root, edges: [edge(root, sequel)] }),
    { directOnly: true, maxNodes: 1, maxRequests: 1 });
  assert.equal(graph.complete, true);
  assert.equal(graph.limits.requests, 1);
  assert.equal(matchRelationshipCandidates(graph, library([{ id: 'sequel', providerIds: { anilist: '32' } }])).status, 'candidate');
});

test('targeted search distinguishes reciprocal edges at the depth limit from unexplored nodes', async () => {
  const root = node(41), last = node(42), unrelated = node(43);
  const reciprocal = edge(last, root, 'PREQUEL', 'automatic', 'target-precedes-source');
  const search = extra => resolveRelationshipGraph(root, async (_type, id) => id === '41'
    ? { node: root, edges: [edge(root, last)] } : { node: last, edges: [reciprocal, ...extra] },
  { pathOnly: true, pathTargets: [unrelated], maxDepth: 1 });
  const items = library([{ id: 'unrelated', providerIds: { anilist: '43' } }]);
  assert.equal(matchRelationshipCandidates(await search([]), items).status, 'none');
  const limited = await search([edge(last, node(44))]);
  assert.ok(limited.issues.some(issue => issue.code === 'depth-limit'));
  assert.equal(matchRelationshipCandidates(limited, items).status, 'incomplete');
});

test('an automatic edge replaces a confirmation-only path to the same entry', async () => {
  const root = node(51), target = node(52);
  const graph = await resolveRelationshipGraph(root, async () => ({
    node: root, edges: [edge(root, target, 'ALTERNATIVE', 'confirmation'), edge(root, target)]
  }), { directOnly: true });
  const result = matchRelationshipCandidates(graph, library([{ id: 'kin', providerIds: { anilist: '52' } }]));
  assert.equal(result.status, 'candidate');
  assert.equal(result.candidates[0].evidence[0].relationshipPath[0].policy, 'automatic');
});

test('targeted continuation paths match a saved parent through absent intermediates without fetching the parent', async () => {
  const selected = node(104), middleTwo = node(103), middleOne = node(102), saved = node(101), sideStory = node(105);
  const byId = new Map([
    ['104', { node: selected, edges: [edge(selected, middleTwo, 'PREQUEL', 'automatic', 'target-precedes-source'), edge(selected, middleTwo, 'PREQUEL', 'automatic', 'target-precedes-source'), edge(selected, sideStory, 'SIDE_STORY', 'confirmation')] }],
    ['103', { node: middleTwo, edges: [edge(middleTwo, middleOne, 'PREQUEL', 'automatic', 'target-precedes-source')] }],
    ['102', { node: middleOne, edges: [edge(middleOne, saved, 'PREQUEL', 'automatic', 'target-precedes-source')] }]
  ]);
  const fetched = [];
  const graph = await resolveRelationshipGraph(selected, async (_type, id) => {
    fetched.push(id);
    return byId.get(id);
  }, { pathOnly: true, pathTargets: [saved] });
  const matches = matchRelationshipCandidates(graph, library([{ id: 'bleach', title: 'Bleach', providerIds: { anilist: '101' } }]));
  assert.deepEqual(fetched, ['104', '103', '102']);
  assert.equal(graph.complete, false, 'targeted path evidence is not a full release graph');
  assert.equal(graph.pathSearch.complete, true);
  assert.equal(graph.pathSearch.matchedTargets.length, 1);
  assert.equal(graph.edges.length, 3, 'confirmation-only branches are excluded from the path');
  assert.equal(matches.status, 'candidate');
  assert.equal(matches.complete, true);
  assert.equal(matches.candidates[0].ref.itemId, 'bleach');
  assert.equal(matches.candidates[0].evidence[0].relationshipPath.length, 3);
  assert.equal(fetched.includes('101'), false, 'the existing parent node is not fetched after its exact ID is reached');
});

test('targeted continuation paths work in reverse chronological selection and detect competing parents', async () => {
  const base = node(111), selected = node(114), middleOne = node(112), middleTwo = node(113);
  const byId = new Map([
    ['114', { node: selected, edges: [edge(selected, middleTwo, 'PREQUEL', 'automatic', 'target-precedes-source')] }],
    ['113', { node: middleTwo, edges: [edge(middleTwo, middleOne, 'PREQUEL', 'automatic', 'target-precedes-source')] }],
    ['112', { node: middleOne, edges: [edge(middleOne, base, 'PREQUEL', 'automatic', 'target-precedes-source')] }]
  ]);
  const graph = await resolveRelationshipGraph(selected, async (_type, id) => byId.get(id), {
    pathOnly: true, pathTargets: [base, middleOne]
  });
  const matches = matchRelationshipCandidates(graph, library([
    { id: 'base-entry', title: 'Original', providerIds: { anilist: '111' } },
    { id: 'competing-entry', title: 'Intermediate', providerIds: { anilist: '112' } }
  ]));
  assert.equal(graph.pathSearch.complete, true);
  assert.equal(matches.status, 'ambiguous');
  assert.equal(matches.candidates.length, 2);
});

test('targeted path search fails closed on provider failure, traversal limits, and circular chains', async () => {
  const root = node(121), middle = node(122), saved = node(123);
  const failed = await resolveRelationshipGraph(root, async (_type, id) => {
    if (id === '121') return { node: root, edges: [edge(root, middle)] };
    throw new Error('offline');
  }, { pathOnly: true, pathTargets: [saved] });
  assert.equal(failed.pathSearch.complete, false);
  assert.equal(matchRelationshipCandidates({ ...failed, nodes: [...failed.nodes, saved], edges: [...failed.edges, edge(middle, saved)] },
    library([{ id: 'saved', providerIds: { anilist: '123' } }])).status, 'incomplete');

  const limited = await resolveRelationshipGraph(root, async () => ({ node: root, edges: [edge(root, middle)] }), {
    pathOnly: true, pathTargets: [saved], maxRequests: 1, concurrency: 1
  });
  assert.equal(limited.pathSearch.complete, false);
  assert.ok(limited.pathSearch.issues.some(issue => issue.code === 'request-limit'));

  const last = node(124);
  const cycle = await resolveRelationshipGraph(root, async (_type, id) => ({
    node: new Map([['121', root], ['122', middle], ['124', last]]).get(id),
    edges: id === '121' ? [edge(root, middle)]
      : id === '122' ? [edge(middle, last)]
        : [edge(last, root)]
  }), { pathOnly: true, pathTargets: [saved] });
  assert.equal(cycle.pathSearch.complete, false);
  assert.ok(cycle.pathSearch.issues.some(issue => issue.code === 'circular-relationship'));
});

test('supports reverse chronological selection through a prequel edge', async () => {
  const s1 = node(11), s2 = node(12), s3 = node(13);
  const graph = await resolveRelationshipGraph(s1, async (_type, id) => ({
    node: [s1, s2, s3].find(item => item.providerId === id),
    edges: id === '11' ? [edge(s1, s2)] : id === '12' ? [edge(s2, s3)] : []
  }));
  assert.equal(graph.complete, true);
  const matches = matchRelationshipCandidates(graph, library([{ id: 's3', providerIds: { anilist: '13' } }]));
  assert.equal(matches.status, 'candidate');
  assert.equal(matches.candidates[0].ref.itemId, 's3');
});

test('confirmation and excluded edges cannot create automatic indirect paths', async () => {
  const root = node(21), side = node(22), sequel = node(23), universe = node(24);
  const fetched = [];
  const graph = await resolveRelationshipGraph(root, async (_type, id) => {
    fetched.push(id);
    if (id === '21') return { node: root, edges: [edge(root, side, 'SIDE_STORY', 'confirmation'), edge(root, universe, 'SAME_UNIVERSE', 'excluded')] };
    if (id === '22') return { node: side, edges: [edge(side, sequel)] };
    throw new Error('must not fetch excluded or indirect confirmation nodes');
  });
  assert.deepEqual(fetched, ['21']);
  assert.equal(graph.edges.length, 2);
  assert.equal(graph.nodes.some(item => item.providerId === '24'), false);
  assert.equal(graph.nodes.some(item => item.providerId === '23'), false);
});

test('AniList adapter policy evidence keeps edge direction and cross-media identity', () => {
  const { normalizeRelationshipEdge } = require('./server/providers/anilist');
  const source = { id: 31, idMal: 310, type: 'ANIME', format: 'TV', status: 'FINISHED' };
  const sequel = normalizeRelationshipEdge(source, { relationType: 'SEQUEL', node: { id: 32, type: 'ANIME', format: 'MOVIE', status: 'FINISHED' } });
  const prequel = normalizeRelationshipEdge(source, { relationType: 'PREQUEL', node: { id: 30, type: 'ANIME', format: 'TV', status: 'FINISHED' } });
  const adaptation = normalizeRelationshipEdge(source, { relationType: 'ADAPTATION', node: { id: 33, type: 'MANGA', format: 'NOVEL', status: 'FINISHED' } });
  const sourceEdge = normalizeRelationshipEdge(source, { relationType: 'SOURCE', node: { id: 34, type: 'MANGA', format: 'MANGA', status: 'FINISHED' } });
  assert.equal(sequel.direction, 'target-follows-source');
  assert.equal(prequel.direction, 'target-precedes-source');
  assert.equal(sequel.policy, 'automatic');
  assert.equal(adaptation.direction, 'target-adapts-source');
  assert.equal(adaptation.policy, 'confirmation');
  assert.deepEqual(adaptation.targetNode.mediaType, { id: 'light-novel', label: 'Light Novel' });
  assert.equal(sourceEdge.direction, 'target-is-source-of-source');
  assert.equal(sourceEdge.policy, 'confirmation');
  assert.equal(normalizeRelationshipEdge(source, { relationType: 'SAME_UNIVERSE', node: { id: 35, type: 'ANIME' } }).policy, 'excluded');
  for (const type of ['PARENT', 'SIDE_STORY', 'SUMMARY', 'COMPILATION']) {
    assert.equal(normalizeRelationshipEdge(source, { relationType: type, node: { id: 36, type: 'ANIME' } }).policy, 'automatic');
  }
  assert.equal(normalizeRelationshipEdge(source, { relationType: 'PARENT', node: { id: 37, type: 'ANIME' } }).direction, 'target-is-parent-of-source');
});

test('multiple related entries that resolve to the same parent produce one candidate', () => {
  const root = node(41), a = node(42), b = node(43);
  const graph = {
    root,
    complete: true,
    nodes: [root, a, b],
    edges: [edge(root, a), edge(root, b)],
    paths: {}
  };
  const parentRef = createEntryRef('library', 'primary', 'p');
  const items = [parent('p', 'g'), child('a', 'g', parentRef, { providerIds: { anilist: '42' } }), child('b', 'g', parentRef, { providerIds: { anilist: '43' } })];
  const matches = matchRelationshipCandidates(graph, library(items));
  assert.equal(matches.status, 'candidate');
  assert.equal(matches.candidates.length, 1);
  assert.equal(matches.candidates[0].ref.itemId, 'p');
  assert.equal(matches.candidates[0].matchedRefs.length, 2);
});

test('a cross-medium edge cannot attach an anime to a saved manga or novel even if marked automatic', () => {
  const root = node(44), manga = node(45, 'MANGA', { format: 'MANGA', mediaType: { id: 'manga', label: 'Manga' } });
  const novel = node(52, 'MANGA', { format: 'NOVEL', mediaType: { id: 'light-novel', label: 'Light Novel' } });
  const graph = { root, complete: true, nodes: [root, manga, novel], edges: [edge(root, manga, 'ADAPTATION'), edge(root, novel, 'ADAPTATION')], paths: {} };
  const parentRef = createEntryRef('library', 'primary', 'series');
  const containers = [
    { scope: 'library', containerId: 'primary', items: [parent('series', 'g')] },
    { scope: 'custom', containerId: 'stable-custom-list', items: [child('manga-entry', 'g', parentRef, { providerMetadata: [{ provider: 'AniList', externalId: '45' }] })] },
    { scope: 'wishlist', containerId: 'Light Novel', items: [child('novel-entry', 'g', parentRef, { providerIds: { anilist: '52' } })] }
  ];
  const before = JSON.stringify(containers);
  const matches = matchRelationshipCandidates(graph, containers);
  assert.equal(matches.status, 'none');
  assert.equal(JSON.stringify(containers), before, 'candidate matching does not move or mutate stored entries');
});

test('missing provider IDs and title-only similarity never create a candidate', () => {
  const root = node(46), related = node(47);
  const graph = { root, complete: true, nodes: [root, related], edges: [edge(root, related)], paths: {} };
  const result = matchRelationshipCandidates(graph, library([{ id: 'same-title', title: 'Season 2' }]));
  assert.equal(result.status, 'none');
  assert.equal(result.candidates.length, 0);
});

test('a MAL match with a contradictory saved AniList ID cannot authorize a relationship', () => {
  const root = node(10), related = node(11, 'ANIME', { malId: '81' });
  const graph = { root, nodes: [root, related], edges: [edge(root, related)], complete: true };
  const result = matchRelationshipCandidates(graph, library([{ id: 'legacy', providerType: 'ANIME', providerIds: { anilist: '12', mal: '81' } }]));
  assert.equal(result.candidates.length, 0);
  assert.ok(result.issues.some(issue => issue.code === 'relationship-conflict'));
});

test('duplicate relation edges are deduplicated and traversal concurrency is bounded', async () => {
  const root = node(48), a = node(49), b = node(50), c = node(51);
  let active = 0, maxActive = 0;
  const graph = await resolveRelationshipGraph(root, async (_type, id) => {
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise(resolve => setTimeout(resolve, 2));
    active--;
    if (id === root.providerId) return { node: root, edges: [edge(root, a), edge(root, a), edge(root, b), edge(root, c)] };
    return { node: [a, b, c].find(item => item.providerId === id), edges: [] };
  }, { concurrency: 2 });
  assert.equal(graph.complete, true);
  assert.equal(graph.edges.length, 3);
  assert.ok(maxActive <= 2);
});

test('competing parents, duplicate provider identity and invalid child reference are not auto-selected', () => {
  const root = node(51), a = node(52), b = node(53);
  const graph = { root, complete: true, nodes: [root, a, b], edges: [edge(root, a), edge(root, b)], paths: {} };
  const competing = matchRelationshipCandidates(graph, library([
    { id: 'a', title: 'A', providerIds: { anilist: '52' } },
    { id: 'b', title: 'B', providerIds: { anilist: '53' } }
  ]));
  assert.equal(competing.status, 'ambiguous');
  const duplicate = matchRelationshipCandidates(graph, library([
    { id: 'same-a', providerIds: { anilist: '52' } }, { id: 'same-b', providerIds: { anilist: '52' } }
  ]));
  assert.equal(duplicate.status, 'ambiguous');
  assert.equal(duplicate.candidates.length, 0);
  const invalidChild = { id: 'bad', providerIds: { anilist: '52' }, franchise: { role: 'child', groupId: 'g', parentRef: { scope: 'wishlist', containerId: 'Anime', itemId: 'missing' } } };
  const invalid = matchRelationshipCandidates({ ...graph, nodes: [root, a], edges: [edge(root, a)] }, library([invalidChild]));
  assert.equal(invalid.status, 'ambiguous');
  assert.equal(invalid.candidates.length, 0);
});

test('incomplete graph and traversal limits never return confident candidates', async () => {
  const root = node(61), childNode = node(62), grandchild = node(63);
  const failed = await resolveRelationshipGraph(root, async () => { throw new Error('offline'); });
  assert.equal(failed.complete, false);
  const incompleteMatch = matchRelationshipCandidates({
    ...failed, nodes: [root, childNode], edges: [edge(root, childNode)]
  }, library([{ id: 'saved', providerIds: { anilist: '62' } }]));
  assert.equal(incompleteMatch.status, 'incomplete');
  assert.equal(incompleteMatch.confidence, 'uncertain');
  const limited = await resolveRelationshipGraph(root, async (_type, id) => ({
    node: id === '61' ? root : childNode,
    edges: id === '61' ? [edge(root, childNode)] : [edge(childNode, grandchild)]
  }), { maxRequests: 1, concurrency: 1 });
  assert.equal(limited.complete, false);
  assert.ok(limited.issues.some(issue => issue.code === 'request-limit'));
  const cachedLocal = matchRelationshipCandidates({ root, complete: true, nodes: [root, childNode], edges: [edge(root, childNode)] },
    library([{ id: 'saved', providerIds: { anilist: '62' } }]), { storageReady: false });
  assert.equal(cachedLocal.status, 'incomplete');
  assert.equal(cachedLocal.candidates.length, 0);
  assert.equal(cachedLocal.confidence, 'uncertain');
});

test('provider failures and invalid edge identities fail closed', async () => {
  const root = node(71);
  const failed = await resolveRelationshipGraph(root, async () => ({ node: node(999), edges: [] }));
  assert.equal(failed.complete, false);
  assert.ok(failed.issues.some(issue => issue.code === 'node-identity-mismatch'));
  const invalid = await resolveRelationshipGraph(root, async () => ({ node: root, edges: [{ ...edge(root, node(72)), target: null }] }));
  assert.equal(invalid.complete, false);
  assert.ok(invalid.issues.some(issue => issue.code === 'invalid-edge'));
});

test('conflicting automatic relationship directions make the graph incomplete', async () => {
  const a = node(81), b = node(82);
  const graph = await resolveRelationshipGraph(a, async (_type, id) => ({
    node: a,
    edges: id === '81' ? [edge(a, b, 'SEQUEL'), edge(a, b, 'PREQUEL', 'automatic', 'target-precedes-source')] : []
  }));
  assert.equal(graph.complete, false);
  assert.ok(graph.issues.some(issue => issue.code === 'relationship-conflict'));
  assert.equal(matchRelationshipCandidates({ ...graph, nodes: [a, b] }, library([{ id: 'b', providerIds: { anilist: '82' } }])).status, 'incomplete');
});

test('circular automatic provider relationships stop traversal and fail closed', async () => {
  const a = node(91), b = node(92), c = node(93);
  const byId = new Map([['91', a], ['92', b], ['93', c]]);
  const edges = new Map([
    ['91', [edge(a, b)]], ['92', [edge(b, c)]], ['93', [edge(c, a)]]
  ]);
  const graph = await resolveRelationshipGraph(a, async (_type, id) => ({ node: byId.get(id), edges: edges.get(id) }));
  assert.equal(graph.complete, false);
  assert.ok(graph.issues.some(issue => issue.code === 'circular-relationship'));
});

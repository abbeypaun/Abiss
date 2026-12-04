import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFranchiseReleaseEvidence, deriveFranchiseOfficialStatus, deriveFranchisePersonalStatus,
  buildEntryPersistenceFields, deriveFranchiseProgress, getProgressAggregationMode,
  mergeFranchiseMetadataFields, shouldReplaceFranchiseReleaseEvidence, validateFranchiseReleaseEvidence
} from './franchise-model.mjs';

const ref = (scope, containerId, itemId) => ({ scope, containerId, itemId });
const member = (id, current, total, unit = { id: 'episodes', label: 'ep' }, rest = {}) => ({
  ref: ref('library', 'primary', id), item: { id, title: id, current, total, progressUnit: unit, ...rest }
});
const providerNode = (id, status, type = 'ANIME') => ({
  provider: 'anilist', providerType: type, providerId: String(id), releaseStatus: status,
  mediaType: { id: type === 'MANGA' ? 'manga' : 'anime', label: type }
});
const makeGraph = (statuses, edges = []) => {
  const nodes = statuses.map(([id, status, type]) => providerNode(id, status, type));
  const root = { provider: 'anilist', providerType: nodes[0].providerType, providerId: nodes[0].providerId };
  const now = Date.now();
  const observations = Object.fromEntries(nodes.map(node => [`anilist:${node.providerType}:${node.providerId}`, {
    provider: node.provider, providerType: node.providerType, providerId: node.providerId,
    observedAt: new Date(now - 1000).toISOString(), expiresAt: new Date(now + 60_000).toISOString()
  }]));
  return buildFranchiseReleaseEvidence({
    root, nodes, complete: true, observations, issues: [],
    edges: edges.map(([from, to, relationType = 'SEQUEL', policy = 'automatic']) => ({
      source: { provider: 'anilist', providerType: 'ANIME', providerId: String(from) },
      target: { provider: 'anilist', providerType: 'ANIME', providerId: String(to) },
      rawRelationType: relationType, direction: 'target-follows-source', policy
    }))
  });
};

test('compatible additive entries aggregate once and keep individual records intact', () => {
  const entries = [member('s1', 28, 28), member('s2', 5, 10)];
  const before = structuredClone(entries);
  const { buckets } = deriveFranchiseProgress(entries);
  assert.equal(buckets.length, 1);
  assert.equal(buckets[0].current, 33);
  assert.equal(buckets[0].total, 38);
  assert.equal(buckets[0].percentage, 33 / 38 * 100);
  assert.deepEqual(entries, before);
});

test('duplicate scoped members are counted once while identical IDs in other containers remain distinct', () => {
  const first = member('parent', 28, 28);
  const child = member('shared-id', 5, 10);
  const sameRefAgain = structuredClone(child);
  const otherContainer = { ...member('shared-id', 2, 3), ref: ref('custom', 'list-a', 'shared-id') };
  const result = deriveFranchiseProgress([first, child, sameRefAgain, otherContainer]);
  assert.equal(result.buckets[0].current, 35);
  assert.equal(result.buckets[0].total, 41);
  assert.equal(result.buckets[0].memberCount, 3);
  assert.ok(result.issues.some(issue => issue.code === 'duplicate-member-reference'));
});

test('mixed units remain separate and custom units default to per-entry unless configured', () => {
  const { buckets } = deriveFranchiseProgress([
    member('anime', 12, 12, { id: 'episodes', label: 'ep' }),
    member('manga', 40, 100, { id: 'chapters', label: 'ch' }),
    member('novel', 2, 8, { id: 'volumes', label: 'vol' }),
    member('custom-a', 4, 9, { id: 'custom:scenes', label: 'scenes' }),
    member('custom-b', 2, 5, { id: 'custom:scenes', label: 'scenes', aggregationMode: 'sum' })
  ]);
  assert.equal(buckets.filter(bucket => bucket.unitId === 'episodes').length, 1);
  assert.equal(buckets.filter(bucket => bucket.unitId === 'chapters').length, 1);
  assert.equal(buckets.filter(bucket => bucket.unitId === 'volumes').length, 1);
  assert.equal(buckets.filter(bucket => bucket.unitId === 'custom:scenes').length, 2);
  assert.ok(buckets.filter(bucket => bucket.unitId === 'custom:scenes').every(bucket => bucket.aggregationMode === 'per-entry'));
  assert.equal(getProgressAggregationMode({ id: 'custom:scenes' }), 'per-entry');
});

test('new entries snapshot category aggregation mode and existing entries keep their item setting', () => {
  const sumDefault = { progressUnit: { id: 'custom:scenes', label: 'scenes', aggregationMode: 'sum' } };
  const created = buildEntryPersistenceFields({ category: 'Scenes', target: { scope: 'category', id: 'Scenes' }, defaults: sumDefault });
  assert.equal(created.progressUnit.aggregationMode, 'sum');
  const edited = buildEntryPersistenceFields({
    category: 'Scenes', target: { scope: 'category', id: 'Scenes' },
    existing: { id: 'old', progressUnit: { id: 'custom:scenes', label: 'scenes', aggregationMode: 'per-entry' } },
    defaults: { progressUnit: { id: 'custom:scenes', label: 'scenes', aggregationMode: 'sum' } }
  });
  assert.equal(edited.progressUnit.aggregationMode, 'per-entry');
});

test('franchise metadata saves change only approved fields on the latest parent record', () => {
  const latest = {
    id: 'parent', title: 'Latest title', rating: 7, current: 4, status: 'Legacy', notes: 'latest note',
    unknownField: { keep: true },
    franchise: { role: 'parent', groupId: 'g', displayTitle: 'Override', artwork: 'cover.png', relationship: { keep: 1 }, releaseEvidence: { previous: true }, opaque: 'keep' }
  };
  const evidence = { schemaVersion: 1, provider: 'anilist' };
  const updated = mergeFranchiseMetadataFields(latest, 'g', { rating: 9, releaseEvidence: evidence }, 99);
  assert.equal(updated.title, 'Latest title');
  assert.equal(updated.rating, 7);
  assert.equal(updated.current, 4);
  assert.equal(updated.status, 'Legacy');
  assert.equal(updated.notes, 'latest note');
  assert.deepEqual(updated.unknownField, { keep: true });
  assert.equal(updated.updatedAt, 99);
  assert.equal(updated.franchise.displayTitle, 'Override');
  assert.equal(updated.franchise.artwork, 'cover.png');
  assert.deepEqual(updated.franchise.relationship, { keep: 1 });
  assert.equal(updated.franchise.opaque, 'keep');
  assert.equal(updated.franchise.rating, 9);
  assert.deepEqual(updated.franchise.releaseEvidence, evidence);
  assert.throws(() => mergeFranchiseMetadataFields(latest, 'other', { rating: 4 }), /changed/);
  assert.throws(() => mergeFranchiseMetadataFields(latest, 'g', { artwork: 'replace' }), /Unsupported/);
});

test('unknown, zero, invalid totals and invalid progress stay distinct and never imply completion', () => {
  const { buckets } = deriveFranchiseProgress([
    member('unknown', 3, null, { id: 'custom:unknown', label: 'unknown' }),
    member('zero', 0, 0, { id: 'custom:zero', label: 'zero' }),
    member('invalid', -1, 10, { id: 'custom:invalid', label: 'invalid' })
  ]);
  const unknown = buckets.find(bucket => bucket.members[0].title === 'unknown');
  const zero = buckets.find(bucket => bucket.members[0].title === 'zero');
  const invalid = buckets.find(bucket => bucket.members[0].title === 'invalid');
  assert.equal(unknown.total, null);
  assert.equal(unknown.allTotalsKnown, false);
  assert.equal(zero.total, 0);
  assert.equal(zero.allTotalsKnown, true);
  assert.equal(zero.percentage, null);
  assert.equal(invalid.current, null);
  assert.equal(invalid.invalidCount, 1);
});

test('partially known sum buckets do not expose a partial denominator or percentage', () => {
  const { buckets } = deriveFranchiseProgress([member('known', 8, 10), member('unknown', 4, null)]);
  assert.equal(buckets[0].knownCurrent, 12);
  assert.equal(buckets[0].knownTotal, 10);
  assert.equal(buckets[0].total, null);
  assert.equal(buckets[0].allTotalsKnown, false);
  assert.equal(buckets[0].percentage, null);
});

test('percent, levels, unspecified units and conflicting modes render per entry', () => {
  const { buckets, issues } = deriveFranchiseProgress([
    member('p1', 40, 100, { id: 'percent', label: '%' }),
    member('p2', 70, 100, { id: 'percent', label: '%' }),
    member('l1', 3, 10, { id: 'levels', label: 'lvl' }),
    member('u1', 4, 8, { id: 'custom:count', label: 'count', aggregationMode: 'sum' }),
    member('u2', 2, 6, { id: 'custom:count', label: 'count', aggregationMode: 'per-entry' })
  ]);
  assert.equal(buckets.filter(bucket => bucket.unitId === 'percent').length, 2);
  assert.ok(buckets.filter(bucket => bucket.unitId === 'percent').every(bucket => bucket.percentage === null));
  assert.equal(buckets.filter(bucket => bucket.unitId === 'levels').length, 1);
  assert.ok(buckets.filter(bucket => bucket.unitId === 'custom:count').every(bucket => bucket.aggregationMode === 'per-entry'));
  assert.ok(issues.some(issue => issue.code === 'conflicting-aggregation-mode'));
});

test('release evidence is tied to a member identity and bounded by provider observation expiry', () => {
  const evidence = makeGraph([['11', 'FINISHED', 'ANIME'], ['12', 'NOT_YET_RELEASED', 'ANIME']], [['11', '12']]);
  assert.ok(evidence);
  const identity = [{ provider: 'anilist', providerType: 'ANIME', providerId: '11' }];
  assert.equal(validateFranchiseReleaseEvidence(evidence, identity).valid, true);
  assert.equal(Date.parse(evidence.freshUntil), Math.min(...evidence.observations.map(item => Date.parse(item.expiresAt))));
  assert.equal(validateFranchiseReleaseEvidence(evidence, [{ ...identity[0], providerId: '99' }]).reason, 'root-not-in-franchise');
  assert.equal(deriveFranchiseOfficialStatus({ releaseEvidence: evidence }, identity).status, 'Ongoing');
  const stale = { ...evidence, freshUntil: new Date(Date.now() - 1000).toISOString() };
  assert.equal(deriveFranchiseOfficialStatus({ releaseEvidence: stale }, identity).status, 'Unknown');
  assert.equal(shouldReplaceFranchiseReleaseEvidence(stale, evidence, identity), true);
  const delayed = structuredClone(evidence);
  delayed.observations = delayed.observations.map(observation => ({
    ...observation,
    observedAt: new Date(Date.parse(observation.observedAt) - 2000).toISOString(),
    expiresAt: new Date(Date.parse(observation.expiresAt) - 2000).toISOString()
  }));
  delayed.observedAt = new Date(Date.parse(evidence.observedAt) - 2000).toISOString();
  delayed.freshUntil = new Date(Date.parse(evidence.freshUntil) - 2000).toISOString();
  assert.equal(shouldReplaceFranchiseReleaseEvidence(evidence, delayed, identity), false);
});

test('evidence can use the existing parent as its stable root across directed relation edges', () => {
  const graph = {
    root: { provider: 'anilist', providerType: 'ANIME', providerId: '52' },
    nodes: [providerNode('51', 'FINISHED'), providerNode('52', 'RELEASING')], complete: true, issues: [],
    observations: Object.fromEntries(['51', '52'].map(id => [`anilist:ANIME:${id}`, {
      provider: 'anilist', providerType: 'ANIME', providerId: id,
      observedAt: new Date(Date.now() - 1000).toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString()
    }])),
    edges: [{
      source: { provider: 'anilist', providerType: 'ANIME', providerId: '51' },
      target: { provider: 'anilist', providerType: 'ANIME', providerId: '52' },
      rawRelationType: 'SEQUEL', direction: 'target-follows-source', policy: 'automatic'
    }]
  };
  const evidence = buildFranchiseReleaseEvidence(graph, { rootIdentity: { provider: 'anilist', providerType: 'ANIME', providerId: '51' } });
  assert.equal(evidence.root.providerId, '51');
  assert.equal(validateFranchiseReleaseEvidence(evidence, [{ provider: 'anilist', providerType: 'ANIME', providerId: '51' }]).valid, true);
  assert.equal(validateFranchiseReleaseEvidence(evidence, [
    { provider: 'anilist', providerType: 'ANIME', providerId: '51' },
    { provider: 'anilist', providerType: 'ANIME', providerId: '52' }
  ]).valid, true);
});

test('confirmation-only and unrelated nodes are not treated as verified franchise members', () => {
  const evidence = makeGraph([
    ['21', 'FINISHED', 'ANIME'], ['22', 'NOT_YET_RELEASED', 'ANIME'], ['23', 'RELEASING', 'ANIME']
  ], [['21', '22', 'SEQUEL', 'automatic'], ['21', '23', 'SAME_UNIVERSE', 'confirmation']]);
  const identity = [{ provider: 'anilist', providerType: 'ANIME', providerId: '21' }];
  assert.equal(deriveFranchiseOfficialStatus({ releaseEvidence: evidence }, identity).status, 'Ongoing');
  const onlyConfirmation = { ...evidence, edges: evidence.edges.filter(edge => edge.policy === 'confirmation') };
  assert.equal(deriveFranchiseOfficialStatus({ releaseEvidence: onlyConfirmation }, identity).status, 'Unknown');
});

test('automatic official status is conservative while manual overrides are explicit and replaceable', () => {
  const identity = [{ provider: 'anilist', providerType: 'ANIME', providerId: '31' }];
  const finished = makeGraph([['31', 'FINISHED', 'ANIME']]);
  const franchise = { releaseEvidence: finished };
  assert.equal(deriveFranchiseOfficialStatus(franchise, identity).status, 'Unknown');
  assert.deepEqual(deriveFranchiseOfficialStatus({ ...franchise, officialStatusOverride: 'Over' }, identity), { status: 'Over', source: 'manual', fresh: true });
  assert.equal(deriveFranchiseOfficialStatus({ ...franchise, officialStatusOverride: 'Automatic' }, identity).status, 'Unknown');
  const providerTerminal = { ...finished, franchiseStatus: { status: 'OVER', scope: 'franchise', provider: 'anilist', provenance: { source: 'official-franchise-field', observedAt: finished.observedAt } } };
  assert.equal(deriveFranchiseOfficialStatus({ releaseEvidence: providerTerminal }, identity).status, 'Over');
  const unsupportedTerminal = { ...finished, franchiseStatus: { status: 'OVER', scope: 'franchise', provider: 'anilist', provenance: {} } };
  assert.equal(deriveFranchiseOfficialStatus({ releaseEvidence: unsupportedTerminal }, identity).status, 'Unknown');
});

test('upcoming requires only unreleased nodes and incomplete/cancelled data remains unknown', () => {
  const upcoming = makeGraph([['41', 'NOT_YET_RELEASED', 'ANIME']]);
  const cancelled = makeGraph([['42', 'CANCELLED', 'ANIME']]);
  const incomplete = { ...upcoming, graphComplete: false };
  const identity = [{ provider: 'anilist', providerType: 'ANIME', providerId: '41' }];
  assert.equal(deriveFranchiseOfficialStatus({ releaseEvidence: upcoming }, identity).status, 'Upcoming');
  assert.equal(deriveFranchiseOfficialStatus({ releaseEvidence: cancelled }, [{ ...identity[0], providerId: '42' }]).status, 'Unknown');
  assert.equal(deriveFranchiseOfficialStatus({ releaseEvidence: incomplete }, identity).status, 'Unknown');
});

test('personal status preserves explicit user completion, legacy values, and future releases', () => {
  const completed = member('finished', 0, null, { id: 'episodes', label: 'ep' }, { status: 'Completed' });
  const future = member('future', 0, null, { id: 'episodes', label: 'ep' }, { status: 'Plan to Watch', provider: 'AniList', providerType: 'ANIME', externalId: '52', providerIds: { anilist: '52' } });
  const evidence = makeGraph([['51', 'FINISHED', 'ANIME'], ['52', 'NOT_YET_RELEASED', 'ANIME']], [['51', '52']]);
  completed.item.provider = 'AniList';
  completed.item.providerType = 'ANIME';
  completed.item.externalId = '51';
  completed.item.providerIds = { anilist: '51' };
  assert.equal(deriveFranchisePersonalStatus([completed, future], evidence).status, 'Completed');
  const legacy = member('legacy', 5, 10, { id: 'episodes', label: 'ep' }, { status: 'Reading', seriesStatus: 'finished' });
  assert.equal(deriveFranchisePersonalStatus([legacy]).status, null);
  assert.equal(deriveFranchisePersonalStatus([member('active', 2, 10, { id: 'episodes', label: 'ep' }, { status: 'In Progress' })]).status, 'In Progress');
});

test('unknown-total progress automation cannot masquerade as explicit completion', () => {
  const item = member('auto', 8, null, { id: 'chapters', label: 'ch' }, {
    status: 'Completed', statusAutomation: { progressState: 'completed', overrides: { status: false, seriesStatus: false } }
  });
  assert.equal(deriveFranchisePersonalStatus([item]).status, null);
  item.item.statusAutomation.overrides.seriesStatus = true;
  assert.equal(deriveFranchisePersonalStatus([item]).status, 'Completed');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareLegacyLibraryImport } from './legacy-import.mjs';

const parent = { id: 'parent', title: 'Main', provider: 'AniList', externalId: '10', providerType: 'ANIME', franchise: { role: 'parent', groupId: 'g1', parentRef: null, rating: 7, displayTitle: 'My title', terminalReleaseEvidence: { schemaVersion: 1, resolutionScope: 'continuation' } }, opaque: { retained: true } };
const child = { id: 'child', title: 'Season 2', provider: 'AniList', externalId: '11', providerType: 'ANIME', franchise: { role: 'child', groupId: 'g1', parentRef: { scope: 'library', containerId: 'primary', itemId: 'parent' } } };
const containers = items => [{ scope: 'library', containerId: 'primary', items }, { scope: 'custom', containerId: 'custom-1', items: [] }];

test('legacy import without franchise metadata preserves group and unknown saved fields', () => {
  const [updated] = prepareLegacyLibraryImport([parent], [{ id: 'parent', title: 'Renamed', rating: 9 }], containers([parent]));
  assert.equal(updated.title, 'Renamed');
  assert.equal(updated.rating, 9);
  assert.deepEqual(updated.franchise, parent.franchise);
  assert.deepEqual(updated.opaque, parent.opaque);
});

test('legacy import null franchise metadata cannot silently ungroup an existing entry', () => {
  const [updated] = prepareLegacyLibraryImport([parent], [{ id: 'parent', title: 'Imported', franchise: null }], containers([parent]));
  assert.deepEqual(updated.franchise, parent.franchise);
});

test('valid franchise records round-trip and may explicitly change a valid relationship', () => {
  const out = prepareLegacyLibraryImport([parent], [parent, child], containers([parent]));
  assert.deepEqual(out.find(item => item.id === 'child').franchise, child.franchise);
  const moved = { ...child, franchise: { ...child.franchise, parentRef: { scope: 'custom', containerId: 'custom-1', itemId: 'other' } } };
  assert.throws(() => prepareLegacyLibraryImport([parent], [parent, moved], [
    ...containers([parent]), { scope: 'custom', containerId: 'custom-1', items: [{ id: 'other', title: 'Other', franchise: { role: 'parent', groupId: 'g2', parentRef: null } }] }
  ]), /invalid series hierarchy/);
});

test('invalid arrays, duplicate IDs, duplicate provider IDs, and invalid hierarchies are rejected', () => {
  assert.throws(() => prepareLegacyLibraryImport([], { id: 'x' }), /JSON array/);
  assert.throws(() => prepareLegacyLibraryImport([], [{ id: 'x', title: 'X' }, { id: 'x', title: 'Duplicate' }]), /duplicate item ID/);
  assert.throws(() => prepareLegacyLibraryImport([], [
    { id: 'x', title: 'X', provider: 'AniList', externalId: '1' },
    { id: 'y', title: 'Y', provider: 'AniList', externalId: '1' }
  ]), /Provider identity .* duplicated/);
  assert.throws(() => prepareLegacyLibraryImport([], [{ id: 'orphan', title: 'Orphan', franchise: child.franchise }]), /invalid series hierarchy/);
});

test('unrelated custom storage references remain valid when imported library records join them', () => {
  const customChild = { ...child, id: 'custom-child', franchise: { ...child.franchise, parentRef: { scope: 'library', containerId: 'primary', itemId: 'parent' } } };
  const out = prepareLegacyLibraryImport([], [parent], [
    { scope: 'library', containerId: 'primary', items: [] },
    { scope: 'custom', containerId: 'custom-1', items: [customChild] }
  ]);
  assert.equal(out[0].id, 'parent');
});

test('provider identities can repeat in separate destinations and typed catalogs', () => {
  const anime = { id: 'a', title: 'Anime', category: 'Anime', provider: 'AniList', externalId: '1' };
  const otherList = { ...anime, id: 'b', targetListId: 'Other' };
  const manga = { ...anime, id: 'c', providerType: 'MANGA' };
  assert.deepEqual(prepareLegacyLibraryImport([], [anime, otherList, manga]), [anime, otherList, manga]);
  assert.throws(() => prepareLegacyLibraryImport([], [anime, { ...anime, id: 'd' }]), /duplicated/);
});

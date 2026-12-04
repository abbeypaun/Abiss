import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MEDIA_TYPE_PRESETS, collectScopedEntries, createCustomMediaType, createEntryRef,
  buildEntryPersistenceFields, entryRefKey, mergeEditedMediaEntry, normalizeMediaEntryMetadata, normalizeProgressUnit, normalizeRelationshipEvidence, resolveEntryRef,
  validateFranchiseHierarchy, deriveFranchiseView
} from './franchise-model.mjs';

const ref = (scope, containerId, itemId) => createEntryRef(scope, containerId, itemId);
const parentItem = groupId => ({ franchise: { role: 'parent', groupId, parentRef: null } });
const childItem = (groupId, parentRef) => ({ franchise: { role: 'child', groupId, parentRef } });

test('presets include current and anticipated media types without coupling category names', () => {
  const ids = MEDIA_TYPE_PRESETS.map(type => type.id);
  for (const id of ['anime', 'tv-show', 'movie', 'book', 'game', 'manga', 'light-novel', 'visual-novel', 'comic', 'webtoon', 'audiobook', 'unspecified']) {
    assert.ok(ids.includes(id));
  }
  const entry = normalizeMediaEntryMetadata({ category: 'My Shelf' }, {
    mediaType: { id: 'manga', label: 'Manga' }, progressUnit: { id: 'chapters', label: 'ch' }
  });
  assert.deepEqual(entry.mediaType, { id: 'manga', label: 'Manga' });
  assert.deepEqual(entry.progressUnit, { id: 'chapters', label: 'ch' });
});

test('custom media types and units use stable unique identifiers', () => {
  const first = createCustomMediaType('Audio Drama');
  assert.equal(first.id, 'custom:audio-drama');
  assert.deepEqual(createCustomMediaType('Audio Drama', [first]), first);
  assert.equal(createCustomMediaType('Audio Drama!', [first]).id, 'custom:audio-drama-2');
  assert.equal(createCustomMediaType('Anime').id.startsWith('custom:'), true);
  const customUnit = normalizeProgressUnit('scenes');
  assert.equal(customUnit.id, 'custom:scenes');
  assert.deepEqual(normalizeProgressUnit('Scenes', '', [customUnit]), customUnit);
  assert.equal(normalizeProgressUnit('episodes').id, 'episodes');
});

test('relationship evidence has a normalized provider-independent shape', () => {
  const relationship = normalizeRelationshipEvidence({
    kind: 'adaptation', confidence: 'provider-verified',
    evidence: [{ provider: 'ExampleCatalog', sourceId: 12, targetId: 'm-4', relationType: 'ADAPTS_FROM' }]
  });
  assert.deepEqual(relationship, {
    kind: 'adaptation', confidence: 'provider-verified',
    evidence: [{ provider: 'ExampleCatalog', sourceId: '12', targetId: 'm-4', relationType: 'ADAPTS_FROM' }]
  });
  assert.throws(() => normalizeRelationshipEvidence({ kind: 'adaptation', confidence: 'certain' }), /confidence/);
});

test('metadata normalization is additive, idempotent and preserves explicit values and unknown fields', () => {
  const source = { id: 'same-id', rating: 8, current: 3, total: null, status: 'legacy', note: 'keep', franchise: { custom: true }, progressUnit: { id: 'pages', label: 'pg' } };
  const defaults = { mediaType: { id: 'book', label: 'Book' }, progressUnit: { id: 'chapters', label: 'ch' } };
  const normalized = normalizeMediaEntryMetadata(source, defaults);
  assert.equal(normalized.total, null);
  assert.equal(normalized.note, 'keep');
  assert.deepEqual(normalized.franchise, { custom: true });
  assert.deepEqual(normalized.mediaType, defaults.mediaType);
  assert.deepEqual(normalized.progressUnit, source.progressUnit);
  assert.deepEqual(normalizeMediaEntryMetadata(normalized, { mediaType: { id: 'manga' }, progressUnit: { id: 'volumes' } }), normalized);
  const defaulted = normalizeMediaEntryMetadata({ id: 'new-category-item' }, defaults);
  const laterCategoryDefaults = normalizeMediaEntryMetadata(defaulted, {
    mediaType: { id: 'light-novel', label: 'Light Novel' }, progressUnit: { id: 'volumes', label: 'vol' }
  });
  assert.deepEqual(laterCategoryDefaults.mediaType, defaults.mediaType);
  assert.deepEqual(laterCategoryDefaults.progressUnit, defaults.progressUnit);
  assert.deepEqual(JSON.parse(JSON.stringify(normalized)), normalized);
});

test('editing preserves IDs, franchise and unknown metadata while keeping item type and unit independent', () => {
  const existing = {
    id: 'existing-id', title: 'Volume 1', rating: 7, current: 12, total: null, status: 'Legacy Status',
    category: 'Reader Shelf', targetListId: 'target-list', order: 4, image: 'art.png', notes: 'keep',
    mediaType: { id: 'manga', label: 'Manga' }, progressUnit: { id: 'chapters', label: 'ch' },
    franchise: { groupId: 'group-x', role: 'child', opaque: 'keep' }, providerMetadata: [{ provider: 'P', value: 1 }],
    unknownFutureField: { keep: true }
  };
  const edited = mergeEditedMediaEntry(existing, {
    title: 'Volume 1 Revised', rating: 8, mediaType: { id: 'anime', label: 'Anime' }, progressUnit: { id: 'episodes', label: 'ep' }
  });
  assert.equal(edited.id, 'existing-id');
  assert.equal(edited.title, 'Volume 1 Revised');
  assert.equal(edited.rating, 8);
  assert.equal(edited.total, null);
  assert.equal(edited.status, 'Legacy Status');
  assert.equal(edited.targetListId, 'target-list');
  assert.equal(edited.order, 4);
  assert.deepEqual(edited.mediaType, existing.mediaType);
  assert.deepEqual(edited.progressUnit, existing.progressUnit);
  assert.deepEqual(edited.franchise, existing.franchise);
  assert.deepEqual(edited.providerMetadata, existing.providerMetadata);
  assert.deepEqual(edited.unknownFutureField, existing.unknownFutureField);
});

test('wizard persistence keeps destination placement and provider type distinct from search category', () => {
  const persisted = buildEntryPersistenceFields({
    category: 'Manga Shelf',
    target: { scope: 'category', id: 'Manga Shelf' },
    pendingMetadata: {
      mediaType: { id: 'anime', label: 'Anime' },
      progressUnit: { id: 'episodes', label: 'ep' }
    },
    defaults: { mediaType: { id: 'manga', label: 'Manga' }, progressUnit: { id: 'chapters', label: 'ch' } }
  });
  assert.deepEqual(persisted, {
    category: 'Manga Shelf', targetListId: 'Manga Shelf',
    mediaType: { id: 'anime', label: 'Anime' }, progressUnit: { id: 'episodes', label: 'ep', aggregationMode: 'sum' }
  });
  const manual = buildEntryPersistenceFields({
    category: 'Manga Shelf', target: { scope: 'category', id: 'Manga Shelf' },
    defaults: { mediaType: { id: 'manga', label: 'Manga' }, progressUnit: { id: 'chapters', label: 'ch' } }
  });
  assert.equal(manual.mediaType.id, 'manga');
  assert.equal(manual.progressUnit.id, 'chapters');
  const edited = buildEntryPersistenceFields({
    category: 'Manga Shelf', target: { scope: 'category', id: 'Manga Shelf' },
    existing: { mediaType: { id: 'comic', label: 'Comic' }, progressUnit: { id: 'pages', label: 'pg' } },
    pendingMetadata: { mediaType: { id: 'anime' }, progressUnit: { id: 'episodes' } },
    defaults: { mediaType: { id: 'manga' }, progressUnit: { id: 'chapters' } }
  });
  assert.equal(edited.mediaType.id, 'comic');
  assert.equal(edited.progressUnit.id, 'pages');
});

test('legacy library JSON remains an array and item fields round-trip without status conversion', () => {
  const legacyEntry = {
    id: 'legacy-id', title: 'Legacy', category: 'Manga Shelf', rating: 5, current: 4, total: null,
    status: 'Reading', mediaType: { id: 'manga', label: 'Manga' }, progressUnit: { id: 'chapters', label: 'ch' }
  };
  const exported = JSON.stringify([legacyEntry]);
  const imported = JSON.parse(exported);
  assert.ok(Array.isArray(imported));
  assert.equal(imported[0].id, 'legacy-id');
  assert.equal(imported[0].status, 'Reading');
  assert.equal(imported[0].rating, 5);
  assert.equal(imported[0].total, null);
  assert.deepEqual(imported[0].mediaType, legacyEntry.mediaType);
  assert.deepEqual(imported[0].progressUnit, legacyEntry.progressUnit);
});

test('scoped references distinguish storage locations and detect same-container duplicate IDs', () => {
  const containers = [
    { scope: 'library', containerId: 'primary', items: [{ id: 'shared' }] },
    { scope: 'custom', containerId: 'list-stable-id', items: [{ id: 'shared' }] },
    { scope: 'wishlist', containerId: 'Anime', items: [{ id: 'shared' }] }
  ];
  assert.notEqual(entryRefKey(ref('library', 'primary', 'shared')), entryRefKey(ref('custom', 'list-stable-id', 'shared')));
  assert.equal(resolveEntryRef(containers, ref('library', 'primary', 'shared')).status, 'found');
  assert.equal(resolveEntryRef(containers, ref('custom', 'list-stable-id', 'shared')).status, 'found');
  const beforeRename = entryRefKey(ref('custom', 'list-stable-id', 'shared'));
  containers[1].title = 'Renamed list';
  assert.equal(entryRefKey(ref('custom', 'list-stable-id', 'shared')), beforeRename);
  containers[0].items.push({ id: 'shared' });
  assert.equal(resolveEntryRef(containers, ref('library', 'primary', 'shared')).status, 'ambiguous');
  assert.equal(resolveEntryRef(containers, ref('library', 'renamed-category-key', 'shared')).status, 'missing');
  assert.equal(collectScopedEntries(containers).length, 4);
});

test('cross-scope child references resolve without moving the child', () => {
  const parentRef = ref('library', 'primary', 'parent');
  const childRef = ref('custom', 'stable-list-id', 'child');
  const containers = [
    { scope: 'library', containerId: 'primary', items: [{ id: 'parent', ...parentItem('group-1') }] },
    { scope: 'custom', containerId: 'stable-list-id', items: [{ id: 'child', category: 'Manga', rating: 6, current: 12, progressUnit: { id: 'chapters', label: 'ch' }, ...childItem('group-1', parentRef) }] }
  ];
  assert.equal(resolveEntryRef(containers, childRef).status, 'found');
  assert.equal(validateFranchiseHierarchy(containers).valid, true);
  assert.equal(containers[1].items[0].category, 'Manga');
  assert.equal(containers[1].items[0].rating, 6);
});

test('invalid, missing, self and ambiguous parent references are reported without mutation', () => {
  const self = ref('library', 'primary', 'self');
  const containers = [
    { scope: 'library', containerId: 'primary', items: [{ id: 'self', ...childItem('g', self) }, { id: 'missing-child', ...childItem('g', ref('wishlist', 'Book', 'absent')) }, { id: 'bad-ref', franchise: { role: 'child', groupId: 'g', parentRef: { scope: 'broken' } } }] }
  ];
  const before = JSON.stringify(containers);
  const result = validateFranchiseHierarchy(containers);
  assert.equal(result.valid, false);
  for (const code of ['self-reference', 'missing-parent', 'invalid-parent-ref']) assert.ok(result.issues.some(issue => issue.code === code));
  assert.equal(JSON.stringify(containers), before);
  const invalidEntry = validateFranchiseHierarchy([{ scope: 'library', containerId: 'primary', items: [{ title: 'No existing ID' }] }]);
  assert.ok(invalidEntry.issues.some(issue => issue.code === 'invalid-entry-ref'));
});

test('non-parent target and circular parent references are rejected', () => {
  const a = ref('library', 'primary', 'a'), b = ref('library', 'primary', 'b');
  const containers = [{ scope: 'library', containerId: 'primary', items: [
    { id: 'a', ...childItem('g', b) }, { id: 'b', ...childItem('g', a) }
  ] }];
  const result = validateFranchiseHierarchy(containers);
  assert.ok(result.issues.some(issue => issue.code === 'invalid-parent-hierarchy'));
  assert.ok(result.issues.some(issue => issue.code === 'circular-reference'));
  const duplicateParents = validateFranchiseHierarchy([{ scope: 'library', containerId: 'primary', items: [
    { id: 'parent-a', ...parentItem('shared-group') }, { id: 'parent-b', ...parentItem('shared-group') }
  ] }]);
  assert.ok(duplicateParents.issues.some(issue => issue.code === 'multiple-group-parents'));
});

test('parent and children retain independent ratings, progress values and units', () => {
  const entries = [
    { id: 'p', rating: 9, current: 2, progressUnit: { id: 'episodes', label: 'ep' }, ...parentItem('g') },
    { id: 'c', rating: 4, current: 120, total: null, progressUnit: { id: 'pages', label: 'pg' }, ...childItem('g', ref('library', 'primary', 'p')) }
  ];
  const normalized = entries.map(item => normalizeMediaEntryMetadata(item));
  assert.equal(normalized[0].rating, 9);
  assert.equal(normalized[1].rating, 4);
  assert.equal(normalized[1].total, null);
  assert.notEqual(normalized[0].progressUnit.id, normalized[1].progressUnit.id);
  assert.equal(normalized[0].current, 2);
  assert.equal(normalized[1].current, 120);
});

test('franchise view gives one parent slot with stable cross-container child references', () => {
  const parentRef = ref('library', 'primary', 'p');
  const containers = [
    { scope: 'library', containerId: 'primary', items: [{ id: 'p', title: 'Season 2', order: 4, ...parentItem('g') }] },
    { scope: 'custom', containerId: 'stable-list', items: [{ id: 'c2', title: 'Movie', order: 2, ...childItem('g', parentRef) }, { id: 'c1', title: 'Season 1', order: 1, ...childItem('g', parentRef) }] },
    { scope: 'wishlist', containerId: 'Anime', items: [{ id: 'outside', title: 'Standalone' }] }
  ];
  const view = deriveFranchiseView(containers);
  assert.equal(view.groups.length, 1);
  assert.equal(view.groups[0].parent.id, 'p');
  assert.deepEqual(view.groups[0].children.map(entry => entry.item.id), ['c1', 'c2']);
  assert.equal(view.childOwners.get(entryRefKey(ref('custom', 'stable-list', 'c1'))), 'g');
  assert.equal(containers[1].items.length, 2);
  assert.equal(containers[2].items.length, 1);
});

test('franchise view leaves invalid, missing, ambiguous and non-parent targets visible', () => {
  const parentRef = ref('library', 'primary', 'p');
  const containers = [
    { scope: 'library', containerId: 'primary', items: [{ id: 'p', ...parentItem('g') }, { id: 'p', ...parentItem('g') }] },
    { scope: 'custom', containerId: 'list', items: [
      { id: 'ambiguous', ...childItem('g', parentRef) },
      { id: 'missing', ...childItem('g', ref('wishlist', 'Anime', 'gone')) },
      { id: 'invalid', franchise: { role: 'child', groupId: 'g', parentRef: { scope: 'bad' } } }
    ] }
  ];
  assert.equal(deriveFranchiseView(containers).groups.length, 0);
});

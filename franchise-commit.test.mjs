import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FRANCHISE_JOURNAL_KEY, commitLocalFranchiseAdd, commitLocalFranchiseUngroup,
  commitLocalSeriesRemoval, commitLocalStoreTransaction, getSeriesRemovalSelection, recoverLocalFranchiseJournal, saveAnimeIdentities, validateFranchiseJournal
} from './franchise-commit.mjs';
import { buildFranchiseReleaseEvidence, createEntryRef, listIdentity } from './franchise-model.mjs';

class MemoryStorage {
  data = new Map();
  failKey = null;
  failOnce = false;
  failAfterWriteKey = null;
  failAfterWriteOnce = false;
  getItem(key) { return this.data.has(key) ? this.data.get(key) : null; }
  setItem(key, value) {
    if (this.failOnce && key === this.failKey) { this.failOnce = false; throw new Error(`blocked ${key}`); }
    this.data.set(key, String(value));
    if (this.failAfterWriteOnce && key === this.failAfterWriteKey) { this.failAfterWriteOnce = false; throw new Error(`failed after writing ${key}`); }
  }
  removeItem(key) { this.data.delete(key); }
}

const makeStorage = () => {
  const storage = new MemoryStorage();
  storage.setItem('mv_local_media', JSON.stringify([{ id: 's1', title: 'Season 1', category: 'Anime', rating: 7, current: 4, total: 12, status: 'Legacy', notes: 'keep', provider: 'AniList', externalId: '1', providerType: 'ANIME' }]));
  storage.setItem('mv_user_custom_lists', JSON.stringify([{ id: 'custom-a', title: 'Manga', category: 'Manga', items: [] }]));
  storage.setItem('mv_wishlist_store', JSON.stringify({ Manga: { title: 'Wishlist', items: [] } }));
  return storage;
};
const parentRef = createEntryRef('library', 'primary', 's1');
const candidate = {
  ref: parentRef, matchedRefs: [parentRef],
  evidence: [{ matchedRef: parentRef, identity: { provider: 'anilist', providerId: '1' } }]
};
const child = (scope = 'library', containerId = 'primary') => ({
  scope, containerId, itemId: 's2',
  entry: { id: 's2', title: 'Season 2', category: scope === 'library' ? 'Anime' : 'Manga', rating: 9, current: 0, total: null, status: 'In Progress', provider: 'AniList', externalId: '2', providerType: 'ANIME', providerIds: { anilist: '2' } }
});
const evidence = { kind: 'continuation', confidence: 'provider-verified', evidence: [{ provider: 'anilist', sourceId: '2', targetId: '1', relationType: 'PREQUEL', relationVersion: 3, direction: 'target-precedes-source', policy: 'automatic' }] };

test('aired-count enrichment preserves a fresh conflicting franchise identity', async () => {
  const storage = makeStorage();
  const observedAt = new Date(Date.now() - 1000).toISOString();
  const entry = {
    id: 'fresh', title: 'Fresh identity', category: 'Anime', provider: 'AniList', providerType: 'ANIME',
    externalId: '7338', providerIds: { anilist: '7338', mal: '7338' }, mediaType: { id: 'anime' },
    shikimoriIdentity: { provider: 'shikimori', mediaType: 'anime', providerId: '7338', malId: '7338',
      anilistId: '7338', franchiseKey: 'different', observedAt }
  };
  storage.setItem('mv_local_media', JSON.stringify([entry]));
  const ref = createEntryRef('library', 'primary', entry.id);
  const airedEpisodeObservedAt = new Date().toISOString();
  const [saved] = await saveAnimeIdentities({
    storage, appId: 'abiss-test', withLock: operation => operation(),
    updates: [{
      ref, destination: listIdentity(ref, entry), preserveIdentity: true, airedEpisodeObservedAt,
      identity: { provider: 'shikimori', mediaType: 'anime', providerId: '7338', malId: '7338',
        anilistId: '7338', franchiseKey: 'darker_than_black', airedEpisodeCount: 1180,
        observedAt: airedEpisodeObservedAt }
    }]
  });
  const [updated] = JSON.parse(storage.getItem('mv_local_media'));
  assert.equal(updated.shikimoriIdentity.franchiseKey, 'different');
  assert.equal(updated.shikimoriIdentity.observedAt, observedAt);
  assert.equal(updated.airedEpisodeCount, 1180);
  assert.equal(updated.airedEpisodeObservedAt, airedEpisodeObservedAt);
  assert.equal(saved.identity.franchiseKey, 'different');
});

test('whole-series changes preserve independent copies and use the store journal', async () => {
  for (const action of ['ungroup', 'delete']) {
    const storage = makeStorage();
    await commitLocalFranchiseAdd({ storage, appId: 'abiss-test', parentRef, child: child(), groupId: 'g', evidence, candidate });
    const store = 'mv_local_media';
    const records = JSON.parse(storage.getItem(store));
    const other = { ...child().entry, id: 'other', targetListId: 'Another Anime List', review: 'keep' };
    storage.setItem(store, JSON.stringify([...records, other]));
    const destination = JSON.stringify(['category', 'Anime']);
    const selection = getSeriesRemovalSelection([{ scope: 'library', containerId: 'primary', items: [...records, other] }], parentRef, destination);
    const args = { storage, appId: 'abiss-test', parentRef, destination, selection, action, withLock: run => run() };
    await assert.rejects(commitLocalSeriesRemoval({ ...args, selection: { ...selection, refs: [parentRef] } }), /membership changed/);
    storage.failAfterWriteKey = store;
    storage.failAfterWriteOnce = true;
    await assert.rejects(commitLocalSeriesRemoval(args), /failed after writing/);
    assert.deepEqual(JSON.parse(storage.getItem(store)), [...records, other]);
    assert.equal(storage.getItem(FRANCHISE_JOURNAL_KEY), null);
    assert.equal(await commitLocalSeriesRemoval(args), 2);
    const standalone = records.map(({ franchise, ...item }) => ({ ...item, groupingIndependent: true }));
    assert.deepEqual(JSON.parse(storage.getItem(store)), action === 'delete' ? [other] : [...standalone, other]);
  }
});

test('historical cross-list links block whole-series changes and detach only in the child’s list', async () => {
  const storage = makeStorage();
  const library = JSON.parse(storage.getItem('mv_local_media'));
  library[0].franchise = { role: 'parent', groupId: 'g', promotedFromStandalone: true };
  storage.setItem('mv_local_media', JSON.stringify(library));
  const childRef = createEntryRef('wishlist', 'Manga', 's2');
  const foreign = { ...child('wishlist', 'Manga').entry, franchise: { role: 'child', groupId: 'g', parentRef } };
  storage.setItem('mv_wishlist_store', JSON.stringify({ Manga: { items: [foreign] } }));
  const destination = JSON.stringify(['category', 'Anime']);
  const selection = getSeriesRemovalSelection([
    { scope: 'library', containerId: 'primary', items: library },
    { scope: 'wishlist', containerId: 'Manga', items: [foreign] }
  ], parentRef, destination);
  assert.equal(selection.crossListCount, 1);
  for (const action of ['ungroup', 'delete']) {
    const before = [...storage.data];
    await assert.rejects(commitLocalSeriesRemoval({
      storage, appId: 'abiss-test', parentRef, destination, selection, action, withLock: run => run()
    }), /linked members/);
    assert.deepEqual([...storage.data], before);
  }
  await commitLocalFranchiseUngroup({ storage, appId: 'abiss-test', childRef });
  assert.deepEqual(JSON.parse(storage.getItem('mv_local_media')), library);
  assert.equal(JSON.parse(storage.getItem('mv_wishlist_store')).Manga.items[0].franchise, undefined);
});

function releaseEvidence(rootId = '2', observedAt = Date.now() - 1000) {
  const root = { provider: 'anilist', providerType: 'ANIME', providerId: rootId };
  const nodes = [
    { ...root, releaseStatus: 'FINISHED' },
    { provider: 'anilist', providerType: 'ANIME', providerId: '1', releaseStatus: 'FINISHED' },
    { provider: 'anilist', providerType: 'ANIME', providerId: '3', releaseStatus: 'NOT_YET_RELEASED' }
  ];
  const iso = timestamp => new Date(timestamp).toISOString();
  return buildFranchiseReleaseEvidence({
    root, nodes, complete: true, issues: [],
    observations: Object.fromEntries(nodes.map(node => [`anilist:ANIME:${node.providerId}`, {
      provider: node.provider, providerType: node.providerType, providerId: node.providerId,
      observedAt: iso(observedAt), expiresAt: iso(observedAt + 60_000)
    }])),
    edges: [{
      source: root, target: { provider: 'anilist', providerType: 'ANIME', providerId: '3' },
      rawRelationType: 'SEQUEL', direction: 'target-follows-source', policy: 'automatic'
    }, {
      source: root, target: { provider: 'anilist', providerType: 'ANIME', providerId: '1' },
      rawRelationType: 'PREQUEL', direction: 'target-precedes-source', policy: 'automatic'
    }]
  }, { now: observedAt + 100 });
}

test('local Add promotes an existing item in place and writes the child already grouped', async () => {
  const storage = makeStorage();
  const original = JSON.parse(storage.getItem('mv_local_media'))[0];
  const result = await commitLocalFranchiseAdd({ storage, appId: 'abiss-test', parentRef, child: child(), groupId: 'group-1', evidence, candidate });
  const items = JSON.parse(storage.getItem('mv_local_media'));
  assert.equal(items.length, 2);
  assert.equal(items[0].id, original.id);
  assert.equal(items[0].rating, original.rating);
  assert.equal(items[0].current, original.current);
  assert.equal(items[0].total, original.total);
  assert.equal(items[0].status, original.status);
  assert.equal(items[0].notes, original.notes);
  const preservedParent = { ...items[0] };
  delete preservedParent.franchise;
  assert.deepEqual(preservedParent, original);
  assert.equal(items[0].franchise.promotedFromStandalone, true);
  assert.deepEqual(items[1].franchise.parentRef, parentRef);
  assert.deepEqual(items[1].franchise.relationship, evidence);
  assert.equal(result.groupId, 'group-1');
  assert.equal(storage.getItem(FRANCHISE_JOURNAL_KEY), null);
});

test('store transaction rolls back every earlier key after a later key write fails', async () => {
  const storage = makeStorage();
  const before = storage.getItem('mv_local_media');
  storage.failKey = 'mv_user_categories';
  storage.failOnce = true;
  await assert.rejects(commitLocalStoreTransaction({
    storage, appId: 'abiss-test', changes: [
      { key: 'mv_local_media', before, after: '[]' },
      { key: 'mv_user_categories', before: null, after: '[]' }
    ]
  }), /blocked mv_user_categories/);
  assert.equal(storage.getItem('mv_local_media'), before);
  assert.equal(storage.getItem('mv_user_categories'), null);
  assert.equal(storage.getItem(FRANCHISE_JOURNAL_KEY), null);
});

test('interrupted store transaction is safely rolled back after reload', async () => {
  const storage = makeStorage();
  const before = storage.getItem('mv_local_media');
  const after = '[]';
  const journal = {
    format: 'abiss-franchise-operation', version: 1, operationId: 'delete-category-1',
    appId: 'abiss-test', accountId: null, kind: 'store-transaction', state: 'applied:mv_local_media',
    changes: [], storeChanges: [{ key: 'mv_local_media', before, after }]
  };
  storage.setItem(FRANCHISE_JOURNAL_KEY, JSON.stringify(journal));
  storage.setItem('mv_local_media', after);
  assert.equal((await recoverLocalFranchiseJournal({ storage, appId: 'abiss-test' })).status, 'rolled-back');
  assert.equal(storage.getItem('mv_local_media'), before);
  assert.equal(storage.getItem(FRANCHISE_JOURNAL_KEY), null);
});

test('store transaction preserves its journal on conflicting data or rollback failure', async () => {
  const storage = makeStorage();
  const before = storage.getItem('mv_local_media');
  const after = '[]';
  const journal = {
    format: 'abiss-franchise-operation', version: 1, operationId: 'delete-category-2',
    appId: 'abiss-test', accountId: null, kind: 'store-transaction', state: 'applied:mv_local_media',
    changes: [], storeChanges: [{ key: 'mv_local_media', before, after }]
  };
  storage.setItem(FRANCHISE_JOURNAL_KEY, JSON.stringify(journal));
  storage.setItem('mv_local_media', '[{"id":"newer","title":"Newer"}]');
  await assert.rejects(recoverLocalFranchiseJournal({ storage, appId: 'abiss-test' }), /conflicting newer data/);
  assert.notEqual(storage.getItem(FRANCHISE_JOURNAL_KEY), null);

  storage.setItem('mv_local_media', after);
  storage.failKey = 'mv_local_media';
  storage.failOnce = true;
  await assert.rejects(recoverLocalFranchiseJournal({ storage, appId: 'abiss-test' }), /blocked mv_local_media/);
  assert.notEqual(storage.getItem(FRANCHISE_JOURNAL_KEY), null);
});

test('group Add persists complete release evidence on the existing parent without replacing its rating or metadata', async () => {
  const storage = makeStorage();
  const prior = JSON.parse(storage.getItem('mv_local_media'))[0];
  prior.franchise = { role: 'parent', groupId: 'kept-group', parentRef: null, displayTitle: 'My title', artwork: 'cover.png', rating: 6, opaque: 'keep' };
  storage.setItem('mv_local_media', JSON.stringify([prior]));
  const snapshot = releaseEvidence();
  await commitLocalFranchiseAdd({ storage, appId: 'abiss-test', parentRef, child: child(), groupId: 'ignored', evidence, releaseEvidence: snapshot, candidate });
  const items = JSON.parse(storage.getItem('mv_local_media'));
  assert.equal(items[0].id, 's1');
  assert.equal(items[0].rating, 7);
  assert.equal(items[0].franchise.groupId, 'kept-group');
  assert.equal(items[0].franchise.displayTitle, 'My title');
  assert.equal(items[0].franchise.artwork, 'cover.png');
  assert.equal(items[0].franchise.rating, 6);
  assert.equal(items[0].franchise.opaque, 'keep');
  assert.deepEqual(items[0].franchise.releaseEvidence, snapshot);
  assert.equal(items[1].franchise.relationship.confidence, 'provider-verified');
});

test('adding a child without a complete release snapshot preserves existing evidence', async () => {
  const storage = makeStorage();
  const firstEvidence = releaseEvidence();
  await commitLocalFranchiseAdd({ storage, appId: 'abiss-test', parentRef, child: child(), groupId: 'g', evidence, releaseEvidence: firstEvidence, candidate });
  const second = child();
  second.itemId = 's3'; second.entry.id = 's3'; second.entry.title = 'Season 3';
  second.entry.externalId = '3'; second.entry.providerIds.anilist = '3';
  const parentCandidate = { ref: parentRef, matchedRefs: [parentRef], evidence: [{ matchedRef: parentRef, identity: { provider: 'anilist', providerId: '1' } }] };
  await commitLocalFranchiseAdd({ storage, appId: 'abiss-test', parentRef, child: second, groupId: 'ignored', evidence, candidate: parentCandidate });
  assert.deepEqual(JSON.parse(storage.getItem('mv_local_media'))[0].franchise.releaseEvidence, firstEvidence);
});

test('cross-store and cross-category grouping are rejected before writing', async () => {
  const storage = makeStorage();
  const localCandidate = {
    ref: createEntryRef('custom', 'custom-a', 'm1'), matchedRefs: [createEntryRef('custom', 'custom-a', 'm1')],
    evidence: [{ matchedRef: createEntryRef('custom', 'custom-a', 'm1'), identity: { provider: 'anilist', providerId: '1' } }]
  };
  storage.setItem('mv_user_custom_lists', JSON.stringify([{ id: 'custom-a', title: 'Manga', category: 'Manga', items: [{ id: 'm1', title: 'Manga 1', providerIds: { anilist: '1' } }] }]));
  const ref = localCandidate.ref;
  const before = [...storage.data];
  await assert.rejects(commitLocalFranchiseAdd({ storage, appId: 'abiss-test', parentRef: ref, child: child('wishlist', 'Manga'), groupId: 'cross-store', evidence, candidate: localCandidate }), /same list/);
  const otherCategory = child();
  otherCategory.entry.targetListId = 'Manga';
  await assert.rejects(commitLocalFranchiseAdd({ storage, appId: 'abiss-test', parentRef, child: otherCategory, groupId: 'cross-category', evidence, candidate }), /same list/);
  assert.deepEqual([...storage.data], before);
});

test('a later child joins the existing parent and keeps the original franchise ID', async () => {
  const storage = makeStorage();
  await commitLocalFranchiseAdd({ storage, appId: 'abiss-test', parentRef, child: child(), groupId: 'stable-group', evidence, candidate });
  const second = child();
  second.itemId = 's3';
  second.entry.id = 's3';
  second.entry.title = 'Season 3';
  second.entry.externalId = '3';
  second.entry.providerIds.anilist = '3';
  const parentCandidate = { ref: parentRef, matchedRefs: [parentRef], evidence: [{ matchedRef: parentRef, identity: { provider: 'anilist', providerId: '1' } }] };
  await commitLocalFranchiseAdd({ storage, appId: 'abiss-test', parentRef, child: second, groupId: 'ignored-new-group', evidence, candidate: parentCandidate });
  const items = JSON.parse(storage.getItem('mv_local_media'));
  assert.equal(items.length, 3);
  assert.equal(items[0].franchise.groupId, 'stable-group');
  assert.equal(items[1].franchise.groupId, 'stable-group');
  assert.equal(items[2].franchise.parentRef.itemId, 's1');
});

test('a newly conflicting franchise key or explicit separation blocks an earlier AniList candidate inside the transaction', async () => {
  const identity = (id, franchiseKey) => ({ provider: 'shikimori', mediaType: 'anime', malId: id, providerId: id,
    anilistId: id, franchiseKey, observedAt: new Date().toISOString() });
  for (const change of [{ groupingIndependent: true }, { shikimoriIdentity: identity('1', 'different') }]) {
    const storage = makeStorage();
    const latest = JSON.parse(storage.getItem('mv_local_media'));
    Object.assign(latest[0], change);
    storage.setItem('mv_local_media', JSON.stringify(latest));
    const before = [...storage.data];
    const addition = child();
    addition.entry.shikimoriIdentity = identity('2', 'selected');
    await assert.rejects(commitLocalFranchiseAdd({ storage, appId: 'test', parentRef, child: addition, groupId: 'g', evidence, candidate }),
      /candidate changed|franchise identity changed/);
    assert.deepEqual([...storage.data], before);
  }
});

test('candidate deletion or a stale provider identity fails before writing', async () => {
  const storage = makeStorage();
  storage.setItem('mv_local_media', '[]');
  await assert.rejects(commitLocalFranchiseAdd({ storage, appId: 'abiss-test', parentRef, child: child(), groupId: 'g', evidence, candidate }), /no longer exists/);
  assert.equal(storage.getItem(FRANCHISE_JOURNAL_KEY), null);
  assert.equal(JSON.parse(storage.getItem('mv_local_media')).length, 0);

  const changedStorage = makeStorage();
  const changed = JSON.parse(changedStorage.getItem('mv_local_media'));
  changed[0].externalId = 'different-provider-id';
  changedStorage.setItem('mv_local_media', JSON.stringify(changed));
  await assert.rejects(commitLocalFranchiseAdd({ storage: changedStorage, appId: 'abiss-test', parentRef, child: child(), groupId: 'g', evidence, candidate }), /candidate changed/);
  assert.equal(JSON.parse(changedStorage.getItem('mv_local_media')).length, 1);
  assert.equal(changedStorage.getItem(FRANCHISE_JOURNAL_KEY), null);
});

test('commit re-reads the parent after lock acquisition and preserves an intervening user edit', async () => {
  const storage = makeStorage();
  const withLock = async operation => {
    const items = JSON.parse(storage.getItem('mv_local_media'));
    items[0].rating = 10;
    items[0].notes = 'edited in another tab before commit';
    storage.setItem('mv_local_media', JSON.stringify(items));
    return operation();
  };
  await commitLocalFranchiseAdd({ storage, appId: 'abiss-test', parentRef, child: child(), groupId: 'fresh-parent', evidence, candidate, withLock });
  const parent = JSON.parse(storage.getItem('mv_local_media'))[0];
  assert.equal(parent.rating, 10);
  assert.equal(parent.notes, 'edited in another tab before commit');
});

test('parent deletion before the commit is revalidated and does not create a child', async () => {
  const storage = makeStorage();
  const withLock = async operation => {
    storage.setItem('mv_local_media', '[]');
    return operation();
  };
  await assert.rejects(commitLocalFranchiseAdd({ storage, appId: 'abiss-test', parentRef, child: child(), groupId: 'g', evidence, candidate, withLock }), /no longer exists/);
  assert.equal(JSON.parse(storage.getItem('mv_local_media')).length, 0);
  assert.equal(storage.getItem(FRANCHISE_JOURNAL_KEY), null);
});

test('a failed custom list Add leaves both records and the journal unchanged', async () => {
  const storage = makeStorage();
  const originalCustom = storage.getItem('mv_user_custom_lists');
  const customRef = createEntryRef('custom', 'custom-a', 'parent');
  const customCandidate = { ref: customRef, matchedRefs: [customRef], evidence: [{ matchedRef: customRef, identity: { provider: 'anilist', providerId: '1' } }] };
  storage.setItem('mv_user_custom_lists', JSON.stringify([{ id: 'custom-a', title: 'Manga', category: 'Manga', items: [{ id: 'parent', title: 'Manga 1', providerIds: { anilist: '1' } }] }]));
  const before = storage.getItem('mv_user_custom_lists');
  storage.failKey = 'mv_user_custom_lists';
  storage.failOnce = true;
  await assert.rejects(commitLocalFranchiseAdd({ storage, appId: 'abiss-test', parentRef: customRef, child: child('custom', 'custom-a'), groupId: 'g', evidence, candidate: customCandidate }), /blocked mv_user_custom_lists/);
  assert.equal(storage.getItem('mv_user_custom_lists'), before);
  assert.equal(storage.getItem(FRANCHISE_JOURNAL_KEY), null);
  assert.notEqual(storage.getItem('mv_user_custom_lists'), originalCustom);
});

test('a write that mutates storage and then fails is rolled back', async () => {
  const storage = makeStorage();
  const before = storage.getItem('mv_local_media');
  storage.failAfterWriteKey = 'mv_local_media';
  storage.failAfterWriteOnce = true;
  await assert.rejects(commitLocalFranchiseAdd({ storage, appId: 'abiss-test', parentRef, child: child(), groupId: 'g', evidence, candidate }), /failed after writing/);
  assert.equal(storage.getItem('mv_local_media'), before);
  assert.equal(storage.getItem(FRANCHISE_JOURNAL_KEY), null);
});

test('a newer conflicting edit is preserved and leaves the recovery journal intact', async () => {
  const storage = makeStorage();
  const baseSetItem = storage.setItem.bind(storage);
  let injected = false;
  storage.setItem = (key, value) => {
    if (key === FRANCHISE_JOURNAL_KEY && String(value).includes('applied:mv_local_media') && !injected) {
      injected = true;
      const current = JSON.parse(storage.getItem('mv_local_media'));
      current[0].review = 'newer edit';
      baseSetItem('mv_local_media', JSON.stringify(current));
      throw new Error('simulated interruption after concurrent edit');
    }
    baseSetItem(key, value);
  };
  await assert.rejects(commitLocalFranchiseAdd({ storage, appId: 'abiss-test', parentRef, child: child(), groupId: 'g', evidence, candidate }), AggregateError);
  assert.equal(JSON.parse(storage.getItem('mv_local_media'))[0].review, 'newer edit');
  assert.notEqual(storage.getItem(FRANCHISE_JOURNAL_KEY), null);
});

test('failed rollback is reported and preserves the journal for recovery', async () => {
  const storage = makeStorage();
  const baseSetItem = storage.setItem.bind(storage);
  let libraryWrites = 0;
  storage.setItem = (key, value) => {
    if (key === 'mv_local_media' && ++libraryWrites === 2) throw new Error('rollback write blocked');
    if (key === FRANCHISE_JOURNAL_KEY && String(value).includes('applied:mv_local_media')) throw new Error('simulated post-write failure');
    baseSetItem(key, value);
  };
  await assert.rejects(commitLocalFranchiseAdd({ storage, appId: 'abiss-test', parentRef, child: child(), groupId: 'g', evidence, candidate }), AggregateError);
  assert.notEqual(storage.getItem(FRANCHISE_JOURNAL_KEY), null);
  assert.equal(JSON.parse(storage.getItem('mv_local_media')).length, 2);
});

test('journal write failure leaves all media stores untouched', async () => {
  const storage = makeStorage();
  const before = ['mv_local_media', 'mv_user_custom_lists', 'mv_wishlist_store'].map(key => storage.getItem(key));
  storage.failKey = FRANCHISE_JOURNAL_KEY;
  storage.failOnce = true;
  await assert.rejects(commitLocalFranchiseAdd({ storage, appId: 'abiss-test', parentRef, child: child(), groupId: 'g', evidence, candidate }), /blocked mv_franchise_operation_journal/);
  assert.deepEqual(['mv_local_media', 'mv_user_custom_lists', 'mv_wishlist_store'].map(key => storage.getItem(key)), before);
});

test('wrong-app and wrong-account journals are rejected and preserved', () => {
  const journal = { format: 'abiss-franchise-operation', version: 1, operationId: 'op', appId: 'a', accountId: 'u', kind: 'group-add', state: 'prepared', changes: [{ action: 'insert', ref: parentRef, entry: { id: 's1', title: 'X', franchise: {} } }] };
  assert.throws(() => validateFranchiseJournal(journal, { appId: 'b', accountId: 'u' }), /another app/);
  assert.throws(() => validateFranchiseJournal(journal, { appId: 'a', accountId: 'other' }), /another account/);
  assert.throws(() => validateFranchiseJournal('{bad', { appId: 'a' }), /invalid JSON/);
});

test('recovery leaves a wrong-account journal untouched', async () => {
  const storage = makeStorage();
  const journal = { format: 'abiss-franchise-operation', version: 1, operationId: 'op', appId: 'abiss-test', accountId: 'user-a', kind: 'group-add', state: 'prepared', parentRef, childRef: createEntryRef('library', 'primary', 's2'), groupId: 'g', affectedRefs: [parentRef, createEntryRef('library', 'primary', 's2')], changes: [{ action: 'insert', ref: createEntryRef('library', 'primary', 's2'), entry: { id: 's2', title: 'Season 2', franchise: { role: 'child', groupId: 'g', parentRef } } }] };
  storage.setItem(FRANCHISE_JOURNAL_KEY, JSON.stringify(journal));
  const before = storage.getItem(FRANCHISE_JOURNAL_KEY);
  await assert.rejects(recoverLocalFranchiseJournal({ storage, appId: 'abiss-test', accountId: 'user-b' }), /another account/);
  assert.equal(storage.getItem(FRANCHISE_JOURNAL_KEY), before);
  assert.equal(JSON.parse(storage.getItem('mv_local_media')).length, 1);
});

test('journal recovery completes an interrupted local child-first commit idempotently', async () => {
  const storage = makeStorage();
  const savedChild = { ...child().entry, id: 's2', franchise: { role: 'child', groupId: 'recover-g', parentRef: parentRef, relationship: evidence } };
  storage.setItem('mv_local_media', JSON.stringify([{ ...JSON.parse(storage.getItem('mv_local_media'))[0] }, savedChild]));
  storage.setItem(FRANCHISE_JOURNAL_KEY, JSON.stringify({
    format: 'abiss-franchise-operation', version: 1, operationId: 'recover-op', appId: 'abiss-test', accountId: null,
    kind: 'group-add', state: 'applied:mv_local_media', parentRef, childRef: createEntryRef('library', 'primary', 's2'), groupId: 'recover-g',
    affectedRefs: [createEntryRef('library', 'primary', 's2'), parentRef],
    changes: [
      { action: 'insert', ref: createEntryRef('library', 'primary', 's2'), entry: savedChild },
      { action: 'franchise', ref: parentRef, beforeFranchise: null, afterFranchise: { role: 'parent', groupId: 'recover-g', parentRef: null, promotedFromStandalone: true } }
    ], beforeStores: {}, afterStoreKeys: []
  }));
  assert.equal((await recoverLocalFranchiseJournal({ storage, appId: 'abiss-test' })).status, 'completed');
  assert.equal((await recoverLocalFranchiseJournal({ storage, appId: 'abiss-test' })).status, 'none');
  const items = JSON.parse(storage.getItem('mv_local_media'));
  assert.equal(items[0].franchise.groupId, 'recover-g');
  assert.equal(items[1].franchise.parentRef.itemId, 's1');
});

test('recovery safely reverses a promotion when its child was never written', async () => {
  const storage = makeStorage();
  const promoted = { role: 'parent', groupId: 'partial-g', parentRef: null, promotedFromStandalone: true };
  const original = JSON.parse(storage.getItem('mv_local_media'));
  original[0].franchise = promoted;
  storage.setItem('mv_local_media', JSON.stringify(original));
  storage.setItem(FRANCHISE_JOURNAL_KEY, JSON.stringify({
    format: 'abiss-franchise-operation', version: 1, operationId: 'partial-op', appId: 'abiss-test', accountId: null,
    kind: 'group-add', state: 'applied:mv_local_media', parentRef, childRef: createEntryRef('library', 'primary', 's2'), groupId: 'partial-g',
    affectedRefs: [createEntryRef('library', 'primary', 's2'), parentRef],
    changes: [
      { action: 'insert', ref: createEntryRef('library', 'primary', 's2'), entry: { ...child().entry, id: 's2', franchise: { role: 'child', groupId: 'partial-g', parentRef } } },
      { action: 'franchise', ref: parentRef, beforeFranchise: null, afterFranchise: promoted }
    ]
  }));
  assert.equal((await recoverLocalFranchiseJournal({ storage, appId: 'abiss-test' })).status, 'rolled-back');
  const items = JSON.parse(storage.getItem('mv_local_media'));
  assert.equal(items.length, 1);
  assert.equal(items[0].franchise, undefined);
  assert.equal(storage.getItem(FRANCHISE_JOURNAL_KEY), null);
});

test('recovery restores existing parent metadata when a grouped child was never written', async () => {
  const storage = makeStorage();
  const original = JSON.parse(storage.getItem('mv_local_media'));
  const before = { role: 'parent', groupId: 'existing-g', parentRef: null, displayTitle: 'Keep', rating: 7, opaque: true };
  const after = { ...before, releaseEvidence: releaseEvidence() };
  original[0].franchise = after;
  original.push({ ...child().entry, id: 's2', franchise: { role: 'child', groupId: 'existing-g', parentRef } });
  storage.setItem('mv_local_media', JSON.stringify(original));
  const childRef = createEntryRef('library', 'primary', 's3');
  storage.setItem(FRANCHISE_JOURNAL_KEY, JSON.stringify({
    format: 'abiss-franchise-operation', version: 1, operationId: 'metadata-recovery', appId: 'abiss-test', accountId: null,
    kind: 'group-add', state: 'prepared', parentRef, childRef, groupId: 'existing-g', affectedRefs: [childRef, parentRef],
    changes: [
      { action: 'insert', ref: childRef, entry: { ...child().entry, id: 's3', franchise: { role: 'child', groupId: 'existing-g', parentRef } } },
      { action: 'franchise', ref: parentRef, beforeFranchise: before, afterFranchise: after }
    ]
  }));
  assert.equal((await recoverLocalFranchiseJournal({ storage, appId: 'abiss-test' })).status, 'rolled-back');
  const restored = JSON.parse(storage.getItem('mv_local_media'))[0];
  assert.deepEqual(restored.franchise, before);
  assert.equal(JSON.parse(storage.getItem('mv_local_media')).length, 2);
});

test('ungrouping one child leaves a parent in place while another child still references it', async () => {
  const storage = makeStorage();
  await commitLocalFranchiseAdd({ storage, appId: 'abiss-test', parentRef, child: child(), groupId: 'group-u', evidence, candidate });
  const second = child();
  second.itemId = 's3';
  second.entry.id = 's3';
  second.entry.title = 'Season 3';
  second.entry.externalId = '3';
  second.entry.providerIds.anilist = '3';
  const parentCandidate = { ref: parentRef, matchedRefs: [parentRef], evidence: [{ matchedRef: parentRef, identity: { provider: 'anilist', providerId: '1' } }] };
  await commitLocalFranchiseAdd({ storage, appId: 'abiss-test', parentRef, child: second, groupId: 'new-id', evidence, candidate: parentCandidate });
  await commitLocalFranchiseUngroup({ storage, appId: 'abiss-test', childRef: createEntryRef('library', 'primary', 's2') });
  const items = JSON.parse(storage.getItem('mv_local_media'));
  assert.equal(items[0].franchise.role, 'parent');
  assert.equal(items[1].franchise, undefined);
  assert.equal(items[2].franchise.parentRef.itemId, 's1');
});

test('competing Add operations serialized against the same provider identity do not duplicate the child', async () => {
  const storage = makeStorage();
  let tail = Promise.resolve();
  const withLock = operation => {
    const next = tail.then(operation);
    tail = next.catch(() => {});
    return next;
  };
  const args = { storage, appId: 'abiss-test', parentRef, child: child(), groupId: 'g', evidence, candidate, withLock };
  const results = await Promise.allSettled([commitLocalFranchiseAdd(args), commitLocalFranchiseAdd(args)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(JSON.parse(storage.getItem('mv_local_media')).filter(item => item.providerIds?.anilist === '2').length, 1);
});

test('ungroup preserves child fields and demotes only a promoted parent with no other children', async () => {
  const storage = makeStorage();
  await commitLocalFranchiseAdd({ storage, appId: 'abiss-test', parentRef, child: child(), groupId: 'group-u', evidence, candidate });
  const items = JSON.parse(storage.getItem('mv_local_media'));
  items[1].review = 'keep this';
  storage.setItem('mv_local_media', JSON.stringify(items));
  await commitLocalFranchiseUngroup({ storage, appId: 'abiss-test', childRef: createEntryRef('library', 'primary', 's2') });
  const after = JSON.parse(storage.getItem('mv_local_media'));
  assert.equal(after[0].franchise, undefined);
  assert.equal(after[1].franchise, undefined);
  assert.equal(after[1].review, 'keep this');
  assert.equal(storage.getItem(FRANCHISE_JOURNAL_KEY), null);
});

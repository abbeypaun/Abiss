import test from 'node:test';
import assert from 'node:assert/strict';
import {
    REQUIRED_STORAGE_KEYS, assessFirebaseSnapshotReplacement, collectAppStorage, createRecoveryBackup, findUnsyncedLocalMedia, getRecoveryBackupMode,
    restoreAppStorage, restoreFirebaseSnapshot, restoreRecoveryBackup, validateRecoveryBackup
} from './recovery-backup.mjs';

class MemoryStorage {
    values = new Map();
    failSet = new Map();
    failRemove = new Map();
    get length() { return this.values.size; }
    key(index) { return [...this.values.keys()][index] ?? null; }
    getItem(key) { return this.values.get(key) ?? null; }
    failOnce(map, key) { map.set(key, (map.get(key) || 0) + 1); }
    setItem(key, value) {
        const remaining = this.failSet.get(key) || 0;
        if (remaining > 0) { this.failSet.set(key, remaining - 1); throw new Error(`set failed: ${key}`); }
        this.values.set(key, String(value));
    }
    removeItem(key) {
        const remaining = this.failRemove.get(key) || 0;
        if (remaining > 0) { this.failRemove.set(key, remaining - 1); throw new Error(`remove failed: ${key}`); }
        this.values.delete(key);
    }
    snapshot() { return new Map(this.values); }
}

function localState(overrides = {}) {
    return {
        mv_local_media: '[]',
        mv_user_categories: '[]',
        mv_user_category_configs: '{}',
        mv_user_custom_lists: '[]',
        mv_wishlist_store: '{}',
        mv_list_prefs: '{}',
        mv_custom_tiers: 'null',
        mv_standalone_tier_items: '[]',
        mv_saved_tier_templates: '[]',
        mv_tier_builder_opened: 'false',
        mv_active_tier_list_title: null,
        mv_theme_preference: null,
        mv_list_default_magenta_v2: null,
        ...overrides
    };
}

test('Firebase cache replacement fails closed for empty, stale, wrong-account, or differently grouped snapshots', () => {
    const item = { id: 'm1', title: 'Local', userId: 'user-a', updatedAt: 4, franchise: { role: 'parent', groupId: 'g1' } };
    const same = { documentId: 'm1', data: structuredClone(item) };
    assert.deepEqual(assessFirebaseSnapshotReplacement([item], [], 'user-a'), {
        safe: false, reason: 'One or more local records are absent from this server snapshot.'
    });
    assert.equal(assessFirebaseSnapshotReplacement([item], [same], 'user-b').safe, false);
    assert.equal(assessFirebaseSnapshotReplacement([item], [{ documentId: 'm1', data: { ...item, franchise: null } }], 'user-a').safe, false);
    assert.equal(assessFirebaseSnapshotReplacement([item], [{ documentId: 'm1', data: { ...item, updatedAt: 3 } }], 'user-a').safe, false);
    assert.equal(assessFirebaseSnapshotReplacement([item], [{ documentId: 'm1', data: { ...item, updatedAt: 5 } }], 'user-a').safe, true);
});

test('Firebase snapshot replacement allows a confirmed empty library only when local storage is empty', () => {
    assert.deepEqual(assessFirebaseSnapshotReplacement([], [], 'user-a'), { safe: true, reason: null });
});

test('Firebase snapshot replacement detects same-timestamp local edits but accepts a newer normalized cloud record', () => {
    const local = { id: 'm1', title: 'Local title', rating: 7, order: 2, updatedAt: 4, extra: { a: 1, b: 2 } };
    const same = { documentId: 'm1', data: { extra: { b: 2, a: 1 }, updatedAt: 4, order: 2, rating: 7, title: 'Local title', id: 'm1' } };
    assert.equal(assessFirebaseSnapshotReplacement([local], [same], 'user-a').safe, true);
    assert.equal(assessFirebaseSnapshotReplacement([local], [{ ...same, data: { ...same.data, rating: 8 } }], 'user-a').safe, false);
    assert.equal(assessFirebaseSnapshotReplacement([local], [{ ...same, data: { ...same.data, rating: 8, updatedAt: 5 } }], 'user-a').safe, true);
    assert.equal(assessFirebaseSnapshotReplacement([local], [same], 'user-a', cloud => ({ ...cloud, mediaType: { id: 'unspecified', label: 'Unspecified' } })).safe, false);
});

function firebaseSnapshot(records = [{ documentId: 'item-1', data: { id: 'item-1', title: 'Saved item', rating: 7 } }], userId = 'user-1') {
    return { status: 'included', appId: 'abiss-test', userId, serverConfirmed: true, media: records };
}

function backup({ state = localState(), firebase = { status: 'local-only', reason: 'firebase-not-configured' }, appId = 'abiss-test' } = {}) {
    return createRecoveryBackup({ localState: state, appId, firebase, exportedAt: '2026-12-02T00:00:00.000Z' });
}

test('capture includes every required Abiss key, current mv_ extras, and excludes unrelated keys', () => {
    const storage = new MemoryStorage();
    storage.setItem('mv_local_media', '[]');
    storage.setItem('mv_future_store', '{"keep":true}');
    storage.setItem('session-token', 'leave out');
    const result = collectAppStorage(storage);
    assert.deepEqual(Object.keys(result).sort(), [...REQUIRED_STORAGE_KEYS, 'mv_future_store'].sort());
    assert.equal(result.mv_local_media, '[]');
    assert.equal(result.mv_theme_preference, null);
    assert.equal(result['session-token'], undefined);
});

test('missing required storage keys are rejected before existing data changes', () => {
    const storage = new MemoryStorage();
    storage.setItem('mv_local_media', '[{"id":"keep","title":"Keep"}]');
    storage.setItem('unrelated', 'unchanged');
    const before = storage.snapshot();
    const incomplete = backup();
    delete incomplete.localState.mv_wishlist_store;
    assert.throws(() => restoreAppStorage(incomplete, storage, { appId: 'abiss-test' }), /missing required storage key/);
    assert.deepEqual(storage.snapshot(), before);
});

test('invalid JSON and incompatible local structures are rejected without touching storage', () => {
    for (const badState of [
        localState({ mv_local_media: '{not json' }),
        localState({ mv_user_categories: '{}' }),
        localState({ mv_user_custom_lists: '[{"items":["bad"]}]' }),
        localState({ mv_tier_builder_opened: '"yes"' }),
        localState({ mv_user_category_configs: '{"Manga":null}' }),
        localState({ mv_list_prefs: '{"Anime":[]}' }),
        localState({ mv_custom_tiers: '[null]' })
    ]) {
        const storage = new MemoryStorage();
        storage.setItem('mv_local_media', '[{"id":"keep","title":"Keep"}]');
        storage.setItem('unrelated', 'still here');
        const before = storage.snapshot();
        assert.throws(() => restoreAppStorage(backup({ state: badState }), storage, { appId: 'abiss-test' }));
        assert.deepEqual(storage.snapshot(), before);
    }
});

test('unsupported versions and app ID mismatches are rejected before mutation', () => {
    const storage = new MemoryStorage();
    storage.setItem('mv_local_media', '[]');
    const before = storage.snapshot();
    const oldVersion = backup();
    oldVersion.version = 1;
    assert.throws(() => restoreAppStorage(oldVersion, storage, { appId: 'abiss-test' }), /format/);
    assert.throws(() => restoreAppStorage(backup(), storage, { appId: 'other-app' }), /belongs to app/);
    assert.deepEqual(storage.snapshot(), before);
});

test('only server-confirmed Firebase snapshots are exportable or restorable', async () => {
    assert.equal(getRecoveryBackupMode('ready'), 'included');
    assert.equal(getRecoveryBackupMode('not-configured'), 'local-only');
    for (const state of ['loading', 'offline', 'error', 'unknown']) assert.equal(getRecoveryBackupMode(state), null);
    const cacheOnly = backup({ firebase: { ...firebaseSnapshot(), serverConfirmed: false } });
    assert.throws(() => validateRecoveryBackup(cacheOnly, { appId: 'abiss-test' }), /not server-confirmed/);

    const storage = new MemoryStorage();
    storage.setItem('mv_local_media', '[]');
    const before = storage.snapshot();
    let writes = 0;
    await assert.rejects(restoreRecoveryBackup(backup({ firebase: firebaseSnapshot() }), {
        storage, appId: 'abiss-test', currentUserId: 'user-1', firebaseState: 'offline',
        writeItem: async () => { writes += 1; }
    }), /server-confirmed/);
    assert.equal(writes, 0);
    assert.deepEqual(storage.snapshot(), before);
});

test('local items missing from or newer than the server snapshot block a complete backup', () => {
    const local = localState({ mv_local_media: JSON.stringify([
        { id: 'missing', title: 'Missing from cloud' },
        { id: 'newer', title: 'Newer locally', updatedAt: 20 },
        { id: 'same', title: 'Synchronized', updatedAt: 10 }
    ]) });
    const cloud = [
        { documentId: 'newer', data: { id: 'newer', title: 'Older cloud copy', updatedAt: 19 } },
        { documentId: 'same', data: { id: 'same', title: 'Synchronized', updatedAt: 10 } }
    ];
    assert.deepEqual(findUnsyncedLocalMedia(local, cloud), ['missing', 'newer']);
    assert.deepEqual(findUnsyncedLocalMedia(localState(), cloud), []);
});

test('Firebase backup contains raw documents keyed by their Firestore IDs', () => {
    const raw = { id: 'item-1', title: 'Saved item', status: 'Legacy', nested: { untouched: true } };
    const result = backup({ firebase: firebaseSnapshot([{ documentId: 'item-1', data: raw }]) });
    assert.deepEqual(validateRecoveryBackup(JSON.parse(JSON.stringify(result)), { appId: 'abiss-test' }).firebase.media[0].data, raw);
});

test('Firebase validation rejects duplicate, mismatched, or malformed raw documents', () => {
    const record = { documentId: 'same', data: { id: 'same', title: 'One' } };
    assert.throws(() => validateRecoveryBackup(backup({ firebase: firebaseSnapshot([record, record]) }), { appId: 'abiss-test' }), /duplicate/);
    assert.throws(() => validateRecoveryBackup(backup({ firebase: firebaseSnapshot([{ documentId: 'path-id', data: { id: 'item-id', title: 'One' } }]) }), { appId: 'abiss-test' }), /invalid or duplicate/);
    assert.throws(() => validateRecoveryBackup(backup({ firebase: { ...firebaseSnapshot(), appId: 'other-app' } }), { appId: 'abiss-test' }), /incomplete/);
});

test('Firebase restore merges backup fields and preserves unrelated fields and documents', async () => {
    const cloud = new Map([
        ['item-1', { id: 'item-1', title: 'Newer title', rating: 4, cloudOnly: 'preserve' }],
        ['cloud-extra', { id: 'cloud-extra', title: 'Extra item' }]
    ]);
    const result = await restoreFirebaseSnapshot(backup({ firebase: firebaseSnapshot() }), {
        appId: 'abiss-test',
        writeItem: async (record, options) => {
            assert.deepEqual(options, { merge: true });
            cloud.set(record.documentId, { ...cloud.get(record.documentId), ...record.data });
        }
    });
    assert.deepEqual(cloud.get('item-1'), { id: 'item-1', title: 'Saved item', rating: 7, cloudOnly: 'preserve' });
    assert.deepEqual(cloud.get('cloud-extra'), { id: 'cloud-extra', title: 'Extra item' });
    assert.deepEqual(result, { succeeded: ['item-1'], failed: [], mode: 'firebase' });
});

test('Firebase user mismatch requires explicit confirmation', async () => {
    const storage = new MemoryStorage();
    storage.setItem('mv_local_media', '[]');
    const before = storage.snapshot();
    const mismatchBackup = backup({ firebase: firebaseSnapshot([], 'backup-user') });
    let prompt;
    let writes = 0;
    const result = await restoreRecoveryBackup(mismatchBackup, {
        storage, appId: 'abiss-test', currentUserId: 'current-user', firebaseState: 'ready',
        confirmRestore: async info => { prompt = info; return false; },
        writeItem: async () => { writes += 1; }
    });
    assert.equal(result.cancelled, true);
    assert.equal(prompt.userMismatch, true);
    assert.equal(prompt.backupUserId, 'backup-user');
    assert.equal(prompt.currentUserId, 'current-user');
    assert.equal(writes, 0);
    assert.deepEqual(storage.snapshot(), before);
});

test('confirmed user mismatch writes into the explicitly selected current account', async () => {
    const storage = new MemoryStorage();
    storage.setItem('mv_local_media', '[]');
    let targetUser;
    const result = await restoreRecoveryBackup(backup({ firebase: firebaseSnapshot(undefined, 'backup-user') }), {
        storage, appId: 'abiss-test', currentUserId: 'current-user', firebaseState: 'ready',
        confirmRestore: async info => info.userMismatch,
        writeItem: async (_record, _options, userId) => { targetUser = userId; }
    });
    assert.equal(result.localRestored, true);
    assert.equal(targetUser, 'current-user');
});

test('restore cancellation does not write cloud or local data', async () => {
    const storage = new MemoryStorage();
    storage.setItem('mv_local_media', '[{"id":"keep","title":"Keep"}]');
    const before = storage.snapshot();
    let writes = 0;
    const result = await restoreRecoveryBackup(backup({ firebase: firebaseSnapshot() }), {
        storage, appId: 'abiss-test', currentUserId: 'user-1', firebaseState: 'ready',
        confirmRestore: async () => false,
        writeItem: async () => { writes += 1; }
    });
    assert.equal(result.cancelled, true);
    assert.equal(writes, 0);
    assert.deepEqual(storage.snapshot(), before);
});

test('local-only backup is not restored while Firebase is active', async () => {
    const storage = new MemoryStorage();
    storage.setItem('mv_local_media', '[]');
    const before = storage.snapshot();
    await assert.rejects(restoreRecoveryBackup(backup(), { storage, appId: 'abiss-test', firebaseState: 'loading' }), /cannot be restored/);
    assert.deepEqual(storage.snapshot(), before);
});

test('partial Firebase failures are listed and local storage is left unchanged', async () => {
    const storage = new MemoryStorage();
    storage.setItem('mv_local_media', '[{"id":"before","title":"Before"}]');
    const before = storage.snapshot();
    const cloud = firebaseSnapshot([
        { documentId: 'ok', data: { id: 'ok', title: 'OK' } },
        { documentId: 'failed', data: { id: 'failed', title: 'Failed' } }
    ]);
    const result = await restoreRecoveryBackup(backup({ state: localState({ mv_local_media: '[{"id":"new","title":"New"}]' }), firebase: cloud }), {
        storage, appId: 'abiss-test', currentUserId: 'user-1', firebaseState: 'ready',
        confirmRestore: async () => true,
        writeItem: async record => { if (record.documentId === 'failed') throw new Error('offline'); }
    });
    assert.deepEqual(result.cloud.succeeded, ['ok']);
    assert.deepEqual(result.cloud.failed, [{ documentId: 'failed', error: 'offline' }]);
    assert.equal(result.localRestored, false);
    assert.deepEqual(storage.snapshot(), before);
});

test('local storage is restored after every cloud write succeeds', async () => {
    const storage = new MemoryStorage();
    storage.setItem('mv_local_media', '[]');
    const result = await restoreRecoveryBackup(backup({ firebase: firebaseSnapshot() }), {
        storage, appId: 'abiss-test', currentUserId: 'user-1', firebaseState: 'ready',
        confirmRestore: async () => true,
        writeItem: async () => {}
    });
    assert.equal(result.localRestored, true);
    assert.equal(storage.getItem('mv_user_categories'), '[]');
});

test('local backup round-trips Item Status and continuation proof without restamping', () => {
    const observedAt = '2026-12-01T00:00:00.000Z';
    const identity = { provider: 'anilist', providerType: 'ANIME', providerId: '51' };
    const continuationProof = { schemaVersion: 1, provider: 'anilist', anchor: identity,
        active: { ...identity, observedAt, releaseStatus: 'RELEASING', provenance: 'anilist-media' }, steps: [], observedAt };
    const media = [{ id: 'm1', title: 'Saved', provider: 'AniList', externalId: '51', providerType: 'ANIME',
        releaseStatus: 'RELEASING', releaseObservedAt: observedAt, current: 1, total: null, rating: 7,
        shikimoriIdentity: { provider: 'shikimori', mediaType: 'anime', malId: '12', providerId: '12', franchiseKey: 'fixture', observedAt },
        franchise: { role: 'parent', groupId: 'g1', continuationProof,
            inventoryEvidence: { provider: 'shikimori', scope: 'anime-franchise', franchiseKey: 'fixture', status: 'Over', observedAt },
            statusRefresh: { outcome: 'unavailable', checkedAt: observedAt },
            terminalReleaseEvidence: { schemaVersion: 1, observedAt, resolutionScope: 'continuation' } } }];
    const state = localState({ mv_local_media: JSON.stringify(media) });
    const data = backup({ state });
    const storage = new MemoryStorage();
    restoreAppStorage(data, storage, { appId: 'abiss-test' });
    assert.deepEqual(JSON.parse(storage.getItem('mv_local_media')), media);
});

test('local restore leaves unrelated browser keys untouched', () => {
    const storage = new MemoryStorage();
    storage.setItem('mv_local_media', '[]');
    storage.setItem('session-token', 'unchanged');
    const result = restoreAppStorage(backup(), storage, { appId: 'abiss-test' });
    assert.equal(result.restoredKeys, Object.values(backup().localState).filter(value => value !== null).length);
    assert.equal(storage.getItem('session-token'), 'unchanged');
});

test('local restore preserves Abiss keys introduced after the backup was made', () => {
    const storage = new MemoryStorage();
    storage.setItem('mv_local_media', '[]');
    storage.setItem('mv_added_after_backup', '{"keep":true}');
    const result = restoreAppStorage(backup(), storage, { appId: 'abiss-test' });
    assert.equal(result.restoredKeys > 0, true);
    assert.equal(storage.getItem('mv_added_after_backup'), '{"keep":true}');
});

test('local restore rolls back after a removal failure', () => {
    const storage = new MemoryStorage();
    storage.setItem('mv_local_media', 'before');
    storage.setItem('mv_theme_preference', 'dark');
    const before = storage.snapshot();
    storage.failOnce(storage.failRemove, 'mv_theme_preference');
    assert.throws(() => restoreAppStorage(backup(), storage, { appId: 'abiss-test' }), /remove failed/);
    assert.deepEqual(storage.snapshot(), before);
});

test('local restore rolls back after a write failure', () => {
    const storage = new MemoryStorage();
    storage.setItem('mv_local_media', 'before');
    const before = storage.snapshot();
    storage.failOnce(storage.failSet, 'mv_local_media');
    assert.throws(() => restoreAppStorage(backup(), storage, { appId: 'abiss-test' }), /set failed/);
    assert.deepEqual(storage.snapshot(), before);
});

test('local restore reports rollback failures instead of swallowing them', () => {
    const storage = new MemoryStorage();
    storage.setItem('mv_local_media', 'before');
    storage.failOnce(storage.failSet, 'mv_local_media');
    storage.failOnce(storage.failSet, 'mv_local_media');
    assert.throws(() => restoreAppStorage(backup(), storage, { appId: 'abiss-test' }), error => (
        error instanceof AggregateError && /rollback also failed/.test(error.message) && error.errors.length >= 2
    ));
});

test('recovery backup export and restore are blocked while a franchise journal is pending', async () => {
    const journalKey = 'mv_franchise_operation_journal';
    assert.throws(() => backup({ state: localState({ [journalKey]: '{"version":1}' }) }), /operation is unresolved/);
    const invalid = backup();
    invalid.localState[journalKey] = '{"version":1}';
    invalid.manifest.storageKeys.push(journalKey);
    assert.throws(() => validateRecoveryBackup(invalid, { appId: 'abiss-test' }), /pending series operation/);

    const storage = new MemoryStorage();
    storage.setItem('mv_local_media', '[{"id":"keep","title":"Keep"}]');
    storage.setItem(journalKey, '{"malformed":true}');
    const before = storage.snapshot();
    await assert.rejects(restoreRecoveryBackup(backup(), { storage, appId: 'abiss-test' }), /needs recovery first/);
    assert.deepEqual(storage.snapshot(), before);
});

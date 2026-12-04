const FORMAT = 'abiss-recovery-backup';
const VERSION = 2;
const APP_KEY_PREFIX = 'mv_';
const FRANCHISE_JOURNAL_KEY = 'mv_franchise_operation_journal';

export const REQUIRED_STORAGE_KEYS = Object.freeze([
    'mv_local_media',
    'mv_user_categories',
    'mv_user_category_configs',
    'mv_user_custom_lists',
    'mv_wishlist_store',
    'mv_list_prefs',
    'mv_custom_tiers',
    'mv_standalone_tier_items',
    'mv_saved_tier_templates',
    'mv_tier_builder_opened',
    'mv_active_tier_list_title',
    'mv_theme_preference',
    'mv_list_default_magenta_v2'
]);

export function collectAppStorage(storage) {
    const state = Object.fromEntries(REQUIRED_STORAGE_KEYS.map(key => [key, storage.getItem(key)]));
    for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (key?.startsWith(APP_KEY_PREFIX) && !Object.hasOwn(state, key)) state[key] = storage.getItem(key);
    }
    return state;
}

export function getRecoveryBackupMode(firebaseState) {
    if (firebaseState === 'not-configured') return 'local-only';
    if (firebaseState === 'ready') return 'included';
    return null;
}

export function findUnsyncedLocalMedia(localState, cloudMedia) {
    const localItems = parseStore(localState, 'mv_local_media') || [];
    if (!cloudMedia.length) return [];
    const cloudById = new Map(cloudMedia.map(record => [record.data.id, record.data]));
    return localItems.filter(item => {
        const cloudItem = cloudById.get(item.id);
        if (!cloudItem) return true;
        const localUpdatedAt = Number(item.updatedAt);
        const cloudUpdatedAt = Number(cloudItem.updatedAt);
        return Number.isFinite(localUpdatedAt) && Number.isFinite(cloudUpdatedAt) && localUpdatedAt > cloudUpdatedAt;
    }).map(item => item.id);
}

export function assessFirebaseSnapshotReplacement(localItems, rawCloudRecords, userId, normalizeCloudItem = value => value) {
    if (!Array.isArray(localItems) || !Array.isArray(rawCloudRecords) || typeof userId !== 'string' || !userId) {
        return { safe: false, reason: 'Snapshot or account identity is incomplete.' };
    }
    const cloudById = new Map();
    for (const record of rawCloudRecords) {
        if (!record || typeof record.documentId !== 'string' || !record.documentId
            || !isRecord(record.data) || record.data.id !== record.documentId || cloudById.has(record.documentId)) {
            return { safe: false, reason: 'The server snapshot contains an invalid or ambiguous document identity.' };
        }
        if (record.data.userId && record.data.userId !== userId) {
            return { safe: false, reason: 'The server snapshot contains a record for another user.' };
        }
        cloudById.set(record.documentId, record.data);
    }
    const seen = new Set();
    for (const item of localItems) {
        const id = String(item?.id ?? '');
        if (!id || seen.has(id)) return { safe: false, reason: 'The local library contains a missing or ambiguous item ID.' };
        seen.add(id);
        if (item.userId && item.userId !== userId) return { safe: false, reason: 'The local library contains records from another account.' };
        const cloudRaw = cloudById.get(id);
        if (!cloudRaw) return { safe: false, reason: 'One or more local records are absent from this server snapshot.' };
        let cloud;
        try { cloud = normalizeCloudItem(cloudRaw); }
        catch { return { safe: false, reason: 'A server record could not be normalized safely.' }; }
        if (!isRecord(cloud)) return { safe: false, reason: 'A server record could not be normalized safely.' };
        if (JSON.stringify(item.franchise ?? null) !== JSON.stringify(cloud.franchise ?? null)) {
            return { safe: false, reason: 'Local and cloud franchise membership differs.' };
        }
        const localUpdatedAt = Number(item.updatedAt), cloudUpdatedAt = Number(cloud.updatedAt);
        if (Number.isFinite(localUpdatedAt) && Number.isFinite(cloudUpdatedAt) && cloudUpdatedAt > localUpdatedAt) continue;
        if (Number.isFinite(localUpdatedAt) && Number.isFinite(cloudUpdatedAt) && localUpdatedAt > cloudUpdatedAt) {
            return { safe: false, reason: 'One or more local records are newer than the server snapshot.' };
        }
        const stableValue = value => {
            if (Array.isArray(value)) return value.map(stableValue);
            if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => [key, stableValue(value[key])]));
            return value;
        };
        const localComparable = { ...item }, cloudComparable = { ...cloud };
        delete localComparable.userId;
        delete cloudComparable.userId;
        if (JSON.stringify(stableValue(localComparable)) !== JSON.stringify(stableValue(cloudComparable))) {
            return { safe: false, reason: 'Local and server fields differ without a newer server timestamp.' };
        }
    }
    return { safe: true, reason: null };
}

export function createRecoveryBackup({ localState, appId, firebase, exportedAt = new Date().toISOString() }) {
    if (localState?.[FRANCHISE_JOURNAL_KEY] != null) {
        throw new Error('A franchise operation is unresolved; finish recovery before creating a recovery backup.');
    }
    const state = { ...localState };
    return {
        format: FORMAT,
        version: VERSION,
        appId,
        exportedAt,
        manifest: {
            requiredStorageKeys: [...REQUIRED_STORAGE_KEYS],
            storageKeys: Object.keys(state).sort()
        },
        localState: state,
        firebase: structuredClone(firebase)
    };
}

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseStore(state, key) {
    const raw = state[key];
    if (raw === null) return null;
    try { return JSON.parse(raw); }
    catch { throw new Error(`${key} contains invalid JSON.`); }
}

function requireRecordArray(value, key, nestedItems = false) {
    if (!Array.isArray(value) || value.some(entry => !isRecord(entry))) {
        throw new Error(`${key} must contain an array of objects.`);
    }
    if (nestedItems && value.some(entry => entry.items !== undefined && (!Array.isArray(entry.items) || entry.items.some(item => !isRecord(item))))) {
        throw new Error(`${key} contains an invalid items array.`);
    }
}

function validateLocalState(state) {
    if (!isRecord(state)) throw new Error('The recovery backup has no local storage data.');
    for (const key of REQUIRED_STORAGE_KEYS) {
        if (!Object.hasOwn(state, key)) throw new Error(`The recovery backup is missing required storage key ${key}.`);
    }
    for (const [key, value] of Object.entries(state)) {
        if (!key.startsWith(APP_KEY_PREFIX) || (value !== null && typeof value !== 'string')) {
            throw new Error('The recovery backup contains invalid local storage data.');
        }
    }
    if (state[FRANCHISE_JOURNAL_KEY] != null) {
        throw new Error('A recovery backup cannot contain a pending franchise operation.');
    }

    const media = parseStore(state, 'mv_local_media');
    if (media !== null) requireRecordArray(media, 'mv_local_media');
    const categories = parseStore(state, 'mv_user_categories');
    if (categories !== null && (!Array.isArray(categories) || categories.some(category => typeof category !== 'string'))) {
        throw new Error('mv_user_categories must contain an array of category names.');
    }
    for (const key of ['mv_user_category_configs', 'mv_list_prefs']) {
        const value = parseStore(state, key);
        if (value !== null && (!isRecord(value) || Object.values(value).some(entry => !isRecord(entry)))) {
            throw new Error(`${key} must contain an object of configuration records.`);
        }
    }
    const customLists = parseStore(state, 'mv_user_custom_lists');
    if (customLists !== null) requireRecordArray(customLists, 'mv_user_custom_lists', true);
    const wishlist = parseStore(state, 'mv_wishlist_store');
    if (wishlist !== null) {
        if (!isRecord(wishlist) || Object.values(wishlist).some(list => !isRecord(list) || (list.items !== undefined && (!Array.isArray(list.items) || list.items.some(item => !isRecord(item)))))) {
            throw new Error('mv_wishlist_store must contain lists with valid items arrays.');
        }
    }
    for (const key of ['mv_standalone_tier_items', 'mv_saved_tier_templates']) {
        const value = parseStore(state, key);
        if (value !== null) requireRecordArray(value, key);
    }
    const customTiers = parseStore(state, 'mv_custom_tiers');
    if (customTiers !== null && ((!isRecord(customTiers) && !Array.isArray(customTiers))
        || Object.values(customTiers).some(tier => !isRecord(tier)))) {
        throw new Error('mv_custom_tiers must contain tier records in an object, array, or null.');
    }
    const tierBuilderOpened = parseStore(state, 'mv_tier_builder_opened');
    if (tierBuilderOpened !== null && typeof tierBuilderOpened !== 'boolean') {
        throw new Error('mv_tier_builder_opened must contain a boolean.');
    }
    for (const key of ['mv_active_tier_list_title', 'mv_theme_preference', 'mv_list_default_magenta_v2']) {
        if (state[key] !== null && typeof state[key] !== 'string') throw new Error(`${key} must contain a string.`);
    }
}

export function validateRecoveryBackup(value, { appId } = {}) {
    if (!isRecord(value) || value.format !== FORMAT || value.version !== VERSION || typeof value.appId !== 'string' || !value.appId) {
        throw new Error('Unsupported or invalid Abiss recovery backup format.');
    }
    if (appId && value.appId !== appId) throw new Error(`This backup belongs to app ${value.appId}, not ${appId}.`);
    if (typeof value.exportedAt !== 'string' || !Number.isFinite(Date.parse(value.exportedAt))) {
        throw new Error('The recovery backup has an invalid export date.');
    }
    validateLocalState(value.localState);

    const manifest = value.manifest;
    const required = [...REQUIRED_STORAGE_KEYS].sort();
    const actualRequired = [...(manifest?.requiredStorageKeys || [])].sort();
    const actualKeys = Object.keys(value.localState).sort();
    if (!manifest || !Array.isArray(manifest.requiredStorageKeys) || !Array.isArray(manifest.storageKeys)
        || JSON.stringify(actualRequired) !== JSON.stringify(required)
        || JSON.stringify([...manifest.storageKeys].sort()) !== JSON.stringify(actualKeys)) {
        throw new Error('The recovery backup manifest is incomplete or inconsistent.');
    }

    const firebase = value.firebase;
    if (!isRecord(firebase) || !['included', 'local-only'].includes(firebase.status)) {
        throw new Error('The recovery backup has an invalid Firebase section.');
    }
    if (firebase.status === 'local-only') {
        if (firebase.reason !== 'firebase-not-configured') throw new Error('The backup does not explain why Firebase data is absent.');
    } else {
        if (firebase.appId !== value.appId || typeof firebase.userId !== 'string' || !firebase.userId
            || firebase.serverConfirmed !== true || !Array.isArray(firebase.media)) {
            throw new Error('The Firebase snapshot is incomplete or not server-confirmed.');
        }
        const ids = new Set();
        for (const record of firebase.media) {
            if (!isRecord(record) || typeof record.documentId !== 'string' || !record.documentId
                || !isRecord(record.data) || typeof record.data.id !== 'string' || !record.data.id
                || record.data.id !== record.documentId || typeof record.data.title !== 'string' || !record.data.title
                || ids.has(record.documentId)) {
                throw new Error('The Firebase snapshot contains an invalid or duplicate document.');
            }
            ids.add(record.documentId);
        }
    }
    return value;
}

function readStoredAppKeys(storage) {
    const state = {};
    for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (key?.startsWith(APP_KEY_PREFIX)) state[key] = storage.getItem(key);
    }
    return state;
}

export function restoreAppStorage(backup, storage, options = {}) {
    validateRecoveryBackup(backup, options);
    const before = readStoredAppKeys(storage);
    const apply = state => {
        // Only replace keys represented by this backup. A newer Abiss build may
        // have introduced app-owned keys after export; keep those unknown keys.
        for (const key of Object.keys(state)) storage.removeItem(key);
        for (const [key, value] of Object.entries(state)) if (value !== null) storage.setItem(key, value);
    };
    try {
        apply(backup.localState);
    } catch (restoreError) {
        const rollbackErrors = [];
        let current = {};
        try { current = readStoredAppKeys(storage); } catch (error) { rollbackErrors.push(error); }
        for (const key of Object.keys(current)) {
            if (!Object.hasOwn(before, key)) {
                try { storage.removeItem(key); } catch (error) { rollbackErrors.push(new Error(`Could not remove ${key} during rollback: ${error.message}`, { cause: error })); }
            }
        }
        for (const [key, value] of Object.entries(before)) {
            try { storage.setItem(key, value); } catch (error) { rollbackErrors.push(new Error(`Could not restore ${key} during rollback: ${error.message}`, { cause: error })); }
        }
        if (rollbackErrors.length) {
            const details = rollbackErrors.map(error => error.message).join('; ');
            throw new AggregateError([restoreError, ...rollbackErrors], `Restore failed (${restoreError.message}) and rollback also failed: ${details}`);
        }
        throw restoreError;
    }
    return { restoredKeys: Object.keys(backup.localState).filter(key => backup.localState[key] !== null).length };
}

export async function restoreFirebaseSnapshot(backup, { writeItem, appId } = {}) {
    validateRecoveryBackup(backup, { appId });
    if (backup.firebase.status !== 'included') return { succeeded: [], failed: [], mode: 'none' };
    if (typeof writeItem !== 'function') throw new Error('A ready Firebase connection is required to restore the cloud snapshot.');
    const outcomes = await Promise.all(backup.firebase.media.map(async record => {
        try {
            await writeItem(record, { merge: true });
            return { documentId: record.documentId, status: 'succeeded' };
        } catch (error) {
            return { documentId: record.documentId, status: 'failed', error: error?.message || String(error) };
        }
    }));
    return {
        succeeded: outcomes.filter(result => result.status === 'succeeded').map(result => result.documentId),
        failed: outcomes.filter(result => result.status === 'failed').map(({ documentId, error }) => ({ documentId, error })),
        mode: 'firebase'
    };
}

export async function restoreRecoveryBackup(backup, {
    storage,
    appId,
    currentUserId = null,
    firebaseState = 'not-configured',
    confirmRestore = async () => true,
    writeItem = null
} = {}) {
    if (storage?.getItem(FRANCHISE_JOURNAL_KEY) != null) {
        throw new Error('A franchise operation needs recovery first; no backup data was restored.');
    }
    validateRecoveryBackup(backup, { appId });
    if (backup.firebase.status === 'included') {
        if (firebaseState !== 'ready' || !currentUserId || !writeItem) {
            throw new Error('A server-confirmed Firebase connection is required; no data was restored.');
        }
    } else if (firebaseState !== 'not-configured') {
        throw new Error('This local-only backup cannot be restored while Firebase is configured; no data was restored.');
    }
    const userMismatch = backup.firebase.status === 'included' && backup.firebase.userId !== currentUserId;
    if (!await confirmRestore({ userMismatch, backupUserId: backup.firebase.userId || null, currentUserId })) {
        return { cancelled: true, localRestored: false, cloud: { succeeded: [], failed: [], mode: 'none' } };
    }

    const cloud = await restoreFirebaseSnapshot(backup, {
        appId,
        writeItem: backup.firebase.status === 'included'
            ? (record, options) => writeItem(record, options, currentUserId)
            : null
    });
    if (cloud.failed.length) return { cancelled: false, localRestored: false, cloud };
    try {
        const local = restoreAppStorage(backup, storage, { appId });
        return { cancelled: false, localRestored: true, local, cloud };
    } catch (localError) {
        return { cancelled: false, localRestored: false, localError: localError.message, cloud };
    }
}

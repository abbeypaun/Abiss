import { createEntryRef, deriveFranchiseView, entryRefKey, findDuplicateMedia, franchiseContinuationAnchors, getProviderIdentities, getProviderTypedIdentities, listIdentity, providerIdentityMatches, resolveEntryRef, shouldReplaceFranchiseReleaseEvidence, validateFranchiseHierarchy, validateFranchiseContinuationProof, validateFranchiseReleaseEvidence } from './franchise-model.mjs';

import { animeFranchiseIdentity, mergeFranchiseMetadataFields } from './franchise-model.mjs';

export const FRANCHISE_JOURNAL_KEY = 'mv_franchise_operation_journal';
const JOURNAL_VERSION = 1;

function parseJson(value, name) {
  try { return JSON.parse(value); }
  catch { throw new Error(`${name} contains invalid JSON.`); }
}

function storeKeyFor(scope) {
  if (scope === 'library') return 'mv_local_media';
  if (scope === 'custom') return 'mv_user_custom_lists';
  if (scope === 'wishlist') return 'mv_wishlist_store';
  throw new Error('Unsupported series storage scope.');
}

function loadContainers(storage) {
  const library = parseJson(storage.getItem('mv_local_media') || '[]', 'Primary library');
  const custom = parseJson(storage.getItem('mv_user_custom_lists') || '[]', 'Custom lists');
  const wishlist = parseJson(storage.getItem('mv_wishlist_store') || '{}', 'Wishlists');
  if (!Array.isArray(library) || !Array.isArray(custom) || !wishlist || typeof wishlist !== 'object' || Array.isArray(wishlist)) {
    throw new Error('Abiss storage has an incompatible structure.');
  }
  return [
    { scope: 'library', containerId: 'primary', items: library },
    ...custom.filter(list => list && typeof list.id === 'string').map(list => ({ scope: 'custom', containerId: list.id, items: Array.isArray(list.items) ? list.items : [] })),
    ...Object.entries(wishlist).map(([id, list]) => ({ scope: 'wishlist', containerId: id, items: Array.isArray(list?.items) ? list.items : [] }))
  ];
}

function itemFor(containers, ref) {
  const resolved = resolveEntryRef(containers, ref);
  if (resolved.status === 'ambiguous') throw new Error(`Entry ${ref.itemId} is duplicated in ${ref.scope}:${ref.containerId}.`);
  if (resolved.status !== 'found') throw new Error(`Entry ${ref.itemId} no longer exists.`);
  return resolved.matches[0].item;
}

function setContainerItems(containers, ref, transform) {
  const container = containers.find(item => item.scope === ref.scope && item.containerId === ref.containerId);
  if (!container) throw new Error(`Storage container ${ref.containerId} no longer exists.`);
  const matches = container.items.filter(item => String(item?.id) === ref.itemId);
  if (matches.length > 1) throw new Error(`Entry ${ref.itemId} is duplicated in ${ref.scope}:${ref.containerId}.`);
  const index = container.items.indexOf(matches[0]);
  const next = transform(matches[0] || null);
  if (matches[0] && next === null) container.items.splice(index, 1);
  else if (matches[0]) container.items[index] = next;
  else if (next) container.items.push(next);
}

function cloneContainers(containers) {
  return containers.map(container => ({ ...container, items: container.items.map(item => ({ ...item })) }));
}

function parseJournal(raw, { appId, accountId } = {}) {
  const journal = typeof raw === 'string' ? parseJson(raw, 'Series operation journal') : raw;
  const storeKeys = ['mv_local_media', 'mv_user_custom_lists', 'mv_wishlist_store', 'mv_user_categories', 'mv_user_category_configs', 'mv_list_prefs'];
  if (!journal || typeof journal !== 'object' || Array.isArray(journal)
    || journal.format !== 'abiss-franchise-operation'
    || journal.version !== JOURNAL_VERSION
    || typeof journal.operationId !== 'string' || !journal.operationId
    || typeof journal.appId !== 'string' || !journal.appId
    || !(journal.state === 'prepared' || (typeof journal.state === 'string' && journal.state.startsWith('applied:')
      && ['mv_local_media', 'mv_user_custom_lists', 'mv_wishlist_store', 'mv_user_categories', 'mv_user_category_configs', 'mv_list_prefs'].includes(journal.state.slice(8))))
    || !(journal.accountId === null || typeof journal.accountId === 'string')
    || !['group-add', 'ungroup', 'store-transaction'].includes(journal.kind)
    || !Array.isArray(journal.changes)) {
    throw new Error('Series operation journal is malformed or unsupported.');
  }
  if (appId && journal.appId !== appId) throw new Error('Series operation journal belongs to another app.');
  if ((journal.accountId || null) !== (accountId || null)) throw new Error('Series operation journal belongs to another account.');
  if (journal.kind === 'store-transaction') {
    const seenStoreKeys = new Set();
    if (journal.changes.length || !Array.isArray(journal.storeChanges) || journal.storeChanges.length < 1
      || journal.storeChanges.length > storeKeys.length || journal.storeChanges.some(change => !change
        || !storeKeys.includes(change.key) || !(change.before === null || typeof change.before === 'string')
        || !(change.after === null || typeof change.after === 'string') || change.before === change.after
        || seenStoreKeys.has(change.key) || !seenStoreKeys.add(change.key))) {
      throw new Error('Store transaction journal is malformed or unsupported.');
    }
    return journal;
  }
  if (journal.changes.length < 1 || journal.changes.length > 2
    || journal.changes.some(change => !change || !['insert', 'franchise'].includes(change.action))) {
    throw new Error('Series operation journal is malformed or unsupported.');
  }
  for (const change of journal.changes) {
    try { createEntryRef(change.ref?.scope, change.ref?.containerId, change.ref?.itemId); }
    catch { throw new Error('Series operation journal contains an invalid entry reference.'); }
    if (change.action === 'franchise' && (!Object.hasOwn(change, 'beforeFranchise') || !Object.hasOwn(change, 'afterFranchise'))) {
      throw new Error('Series operation journal is missing its recovery state.');
    }
    if (change.action === 'insert' && (!change.entry || change.entry.id !== change.ref.itemId || !change.entry.franchise)) {
      throw new Error('Series operation journal contains an invalid new entry.');
    }
  }
  if (!journal.parentRef || !journal.childRef || !journal.groupId
    || entryRefKey(journal.parentRef) === entryRefKey(journal.childRef)
    || !Array.isArray(journal.affectedRefs)) {
    throw new Error('Series operation journal is missing its scoped operation references.');
  }
  try {
    createEntryRef(journal.parentRef.scope, journal.parentRef.containerId, journal.parentRef.itemId);
    createEntryRef(journal.childRef.scope, journal.childRef.containerId, journal.childRef.itemId);
    journal.affectedRefs.forEach(ref => createEntryRef(ref.scope, ref.containerId, ref.itemId));
  } catch { throw new Error('Series operation journal contains an invalid affected reference.'); }
  if (journal.kind === 'group-add') {
    const insert = journal.changes.find(change => change.action === 'insert');
    if (!insert || entryRefKey(insert.ref) !== entryRefKey(journal.childRef)
      || insert.entry.franchise.groupId !== journal.groupId
      || insert.entry.franchise.role !== 'child'
      || entryRefKey(insert.entry.franchise.parentRef) !== entryRefKey(journal.parentRef)) {
      throw new Error('Series operation journal has inconsistent group-add data.');
    }
  } else if (journal.changes.some(change => change.action !== 'franchise')) {
    throw new Error('Series operation journal has inconsistent ungroup data.');
  }
  return journal;
}

function writeKey(storage, key, value) {
  if (value === null) storage.removeItem(key);
  else storage.setItem(key, value);
  if (storage.getItem(key) !== value) throw new Error(`Could not verify local storage write for ${key}.`);
}

function serializeChangedStores(storage, beforeContainers, afterContainers, changes) {
  const refs = changes.map(change => change.ref);
  const keys = [...new Set(refs.map(ref => storeKeyFor(ref.scope)))];
  const before = new Map(keys.map(key => [key, storage.getItem(key)]));
  const after = new Map();
  for (const ref of refs) {
    const key = storeKeyFor(ref.scope);
    if (after.has(key)) continue;
    if (key === 'mv_local_media') after.set(key, JSON.stringify(afterContainers.find(c => c.scope === 'library').items));
    else if (key === 'mv_user_custom_lists') {
      const current = parseJson(before.get(key) || '[]', 'Custom lists');
      const affected = new Set(refs.filter(ref => ref.scope === 'custom').map(ref => ref.containerId));
      const changed = new Map(afterContainers.filter(c => c.scope === 'custom' && affected.has(c.containerId)).map(c => [c.containerId, c.items]));
      after.set(key, JSON.stringify(current.map(list => changed.has(list.id) ? { ...list, items: changed.get(list.id) } : list)));
    } else {
      const current = parseJson(before.get(key) || '{}', 'Wishlists');
      const next = { ...current };
      const affected = new Set(refs.filter(ref => ref.scope === 'wishlist').map(ref => ref.containerId));
      for (const container of afterContainers.filter(c => c.scope === 'wishlist' && affected.has(c.containerId))) {
        next[container.containerId] = { ...(next[container.containerId] || {}), items: container.items };
      }
      after.set(key, JSON.stringify(next));
    }
  }
  return { before, after };
}

// Patch provider fields on the latest records inside the same lock used by Add and restore.
export async function saveAnimeIdentities({ storage, appId, updates, withLock }) {
  if (!updates.length) return;
  return withLock(async () => {
    const containers = loadContainers(storage);
    const changed = [];
    for (const { ref, identity, destination, preserveIdentity = false, airedEpisodeObservedAt } of updates) {
      const match = resolveEntryRef(containers, ref);
      if (match.status !== 'found') continue;
      const { item } = match.matches[0];
      const currentIdentity = animeFranchiseIdentity(item);
      const nextIdentity = preserveIdentity ? currentIdentity : identity;
      if (listIdentity(ref, item) !== destination || !animeFranchiseIdentity({ ...item, shikimoriIdentity: nextIdentity })) continue;
      if (preserveIdentity && (!animeFranchiseIdentity({ ...item, shikimoriIdentity: identity })
        || (Number.isSafeInteger(item.airedEpisodeCount) && item.airedEpisodeCount > 0)
        || (Number.isSafeInteger(currentIdentity?.airedEpisodeCount) && currentIdentity.airedEpisodeCount > 0)
        || !(Number.isSafeInteger(identity.airedEpisodeCount) && identity.airedEpisodeCount > 0))) continue;
      if (!preserveIdentity && Date.parse(currentIdentity?.observedAt) >= Date.parse(identity.observedAt)) continue;
      if (!preserveIdentity) {
        item.shikimoriIdentity = identity;
      }
      item.providerIds = { ...item.providerIds, mal: nextIdentity.malId };
      if (Number.isSafeInteger(identity.airedEpisodeCount) && identity.airedEpisodeCount > 0) {
        item.airedEpisodeCount = identity.airedEpisodeCount;
        item.airedEpisodeObservedAt = airedEpisodeObservedAt || identity.observedAt;
      }
      changed.push({ ref, identity: nextIdentity });
    }
    if (!changed.length) return;
    const { before, after } = serializeChangedStores(storage, containers, containers, changed);
    await commitLocalStoreTransaction({ storage, appId, changes: [...after].map(([key, value]) => ({ key, before: before.get(key), after: value })) });
    return changed;
  });
}

// Called while the Series lock is held, after the response's group signature has been checked.
export async function persistSeriesVerification(storage, appId, ref, groupId, fields) {
  const containers = loadContainers(storage);
  const latest = itemFor(containers, ref);
  setContainerItems(containers, ref, () => mergeFranchiseMetadataFields(latest, groupId, fields));
  const { before, after } = serializeChangedStores(storage, containers, containers, [{ ref }]);
  const key = storeKeyFor(ref.scope);
  await commitLocalStoreTransaction({ storage, appId, changes: [{ key, before: before.get(key), after: after.get(key) }] });
}

export function validateFranchiseJournal(value, options = {}) {
  return parseJournal(value, options);
}

export async function commitLocalStoreTransaction({ storage, appId, accountId = null, changes, operationId, withLock = async operation => operation() } = {}) {
  if (!storage || !appId || !Array.isArray(changes) || !changes.length) throw new TypeError('Storage, app ID and store changes are required.');
  return withLock(async () => {
    if (storage.getItem(FRANCHISE_JOURNAL_KEY) !== null) throw new Error('A previous operation needs recovery first.');
    const allowed = new Set(['mv_local_media', 'mv_user_custom_lists', 'mv_wishlist_store', 'mv_user_categories', 'mv_user_category_configs', 'mv_list_prefs']);
    const unique = new Set();
    const storeChanges = changes.map(change => {
      if (!change || !allowed.has(change.key) || unique.has(change.key)
        || !(change.after === null || typeof change.after === 'string')) throw new Error('A store transaction contains invalid changes.');
      unique.add(change.key);
      const before = storage.getItem(change.key);
      if (before !== change.before) throw new Error(`Stored data changed before ${change.key} could be updated.`);
      if (before === change.after) throw new Error(`The proposed ${change.key} update has no change.`);
      return { key: change.key, before, after: change.after };
    });
    if (storeChanges.length > allowed.size) throw new Error('A store transaction contains too many changes.');
    const journal = {
      format: 'abiss-franchise-operation', version: JOURNAL_VERSION,
      operationId: operationId || globalThis.crypto?.randomUUID?.() || `op_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      appId, accountId: accountId || null, kind: 'store-transaction', state: 'prepared', changes: [], storeChanges
    };
    validateFranchiseJournal(journal, { appId, accountId });
    const journalValue = JSON.stringify(journal);
    storage.setItem(FRANCHISE_JOURNAL_KEY, journalValue);
    if (storage.getItem(FRANCHISE_JOURNAL_KEY) !== journalValue) throw new Error('Could not verify the recovery journal; no records were changed.');
    const attempted = [];
    try {
      for (const change of storeChanges) {
        attempted.push(change);
        writeKey(storage, change.key, change.after);
        journal.state = `applied:${change.key}`;
        storage.setItem(FRANCHISE_JOURNAL_KEY, JSON.stringify(journal));
      }
      storage.removeItem(FRANCHISE_JOURNAL_KEY);
      return { operationId: journal.operationId };
    } catch (error) {
      const rollbackErrors = [];
      for (const change of attempted.reverse()) {
        try {
          const current = storage.getItem(change.key);
          if (current === change.after) writeKey(storage, change.key, change.before);
          else if (current !== change.before) throw new Error(`Conflicting newer data found in ${change.key}; rollback was not applied.`);
        } catch (rollbackError) { rollbackErrors.push(rollbackError); }
      }
      if (!rollbackErrors.length) {
        try { storage.removeItem(FRANCHISE_JOURNAL_KEY); }
        catch (rollbackError) { rollbackErrors.push(rollbackError); }
      }
      if (rollbackErrors.length) throw new AggregateError([error, ...rollbackErrors], `Store transaction failed and recovery is required: ${rollbackErrors.map(e => e.message).join('; ')}`);
      throw error;
    }
  });
}

export function getSeriesRemovalSelection(containers, parentRef, destination) {
  const parentKey = entryRefKey(parentRef);
  const group = deriveFranchiseView(containers).groups.find(entry => entryRefKey(entry.parentRef) === parentKey);
  if (!group || listIdentity(parentRef, group.parent) !== destination) throw new Error('The series is no longer in this list.');
  const localChildren = group.children.filter(({ ref, item }) => listIdentity(ref, item) === destination);
  return {
    groupId: group.groupId,
    title: group.parent.franchise.displayTitle || group.parent.title,
    refs: [parentRef, ...localChildren.map(child => child.ref)],
    crossListCount: group.children.length - localChildren.length
  };
}

export async function commitLocalSeriesRemoval({ storage, appId, accountId = null, parentRef, destination, selection, action, withLock }) {
  if (!['ungroup', 'delete'].includes(action)) throw new TypeError('Choose a supported series action.');
  return withLock(async () => {
    const beforeContainers = loadContainers(storage);
    if (!validateFranchiseHierarchy(beforeContainers).valid) throw new Error('Existing series references need repair.');
    const current = getSeriesRemovalSelection(beforeContainers, parentRef, destination);
    if (current.crossListCount) throw new Error('Remove the linked members in their own lists before changing this series.');
    const memberKeys = refs => refs.map(entryRefKey).sort();
    if (current.groupId !== selection?.groupId || JSON.stringify(memberKeys(current.refs)) !== JSON.stringify(memberKeys(selection.refs))) {
      throw new Error('Series membership changed. Reopen the confirmation to review the current members.');
    }

    const afterContainers = cloneContainers(beforeContainers);
    for (const ref of current.refs) {
      setContainerItems(afterContainers, ref, item => {
        if (action === 'delete') return null;
        const { franchise, ...record } = item;
        return { ...record, groupingIndependent: true };
      });
    }
    if (!validateFranchiseHierarchy(afterContainers).valid) throw new Error('This change would leave an invalid series relationship.');
    const { before, after } = serializeChangedStores(storage, beforeContainers, afterContainers, current.refs.map(ref => ({ ref })));
    await commitLocalStoreTransaction({
      storage, appId, accountId,
      changes: [...after].map(([key, value]) => ({ key, before: before.get(key), after: value }))
    });
    return current.refs.length;
  });
}

export async function commitLocalFranchiseAdd({
  storage, appId, accountId = null, parentRef, child, operationId,
  groupId, evidence, releaseEvidence = null, continuationProof = null, candidate = null, withLock = async operation => operation()
}) {
  if (!storage || !appId || !parentRef || !(child?.itemId || child?.entry?.id)) throw new TypeError('Storage, app ID, parent reference and child are required.');
  const normalizedParentRef = createEntryRef(parentRef.scope, parentRef.containerId, parentRef.itemId);
  const childRef = createEntryRef(child.scope, child.containerId, child.itemId || child.entry?.id);
  if (entryRefKey(normalizedParentRef) === entryRefKey(childRef)) throw new Error('An entry cannot be its own parent.');
  const opId = operationId || globalThis.crypto?.randomUUID?.() || `op_${Date.now()}_${Math.random().toString(36).slice(2)}`;

  return withLock(async () => {
    if (storage.getItem(FRANCHISE_JOURNAL_KEY) !== null) throw new Error('A previous series operation needs recovery first.');
    const beforeContainers = loadContainers(storage);
    const parent = itemFor(beforeContainers, normalizedParentRef);
    const destination = listIdentity(childRef, child.entry);
    if (listIdentity(normalizedParentRef, parent) !== destination) throw new Error('Series members must belong to the same list.');
    const hierarchy = validateFranchiseHierarchy(beforeContainers);
    if (!hierarchy.valid) throw new Error('Existing series references are invalid; no data was changed.');
    if (parent.franchise && parent.franchise.role !== 'parent') throw new Error('The selected existing entry is no longer a valid series parent.');
    if (candidate) {
      if (entryRefKey(candidate.ref) !== entryRefKey(normalizedParentRef) || !Array.isArray(candidate.matchedRefs) || !Array.isArray(candidate.evidence)) {
        throw new Error('The relationship candidate is invalid or stale.');
      }
      for (const matchedRef of candidate.matchedRefs) {
        const matched = itemFor(beforeContainers, matchedRef);
        const evidenceMatch = candidate.evidence.find(item => entryRefKey(item.matchedRef) === entryRefKey(matchedRef));
        if (evidence.kind === 'franchise-membership' && (!animeFranchiseIdentity(matched)?.franchiseKey
          || animeFranchiseIdentity(matched).franchiseKey !== animeFranchiseIdentity(child.entry)?.franchiseKey
          || evidence.franchiseKey !== animeFranchiseIdentity(matched).franchiseKey)) throw new Error('The verified franchise identity changed.');
        if (parent.groupingIndependent || matched.groupingIndependent || listIdentity(matchedRef, matched) !== destination || !evidenceMatch
          || !getProviderIdentities(matched).some(identity => evidenceMatch.identity && providerIdentityMatches(identity, evidenceMatch.identity))) {
          throw new Error('The relationship candidate changed before saving.');
        }
        if (matched.franchise?.role === 'child' && entryRefKey(matched.franchise.parentRef) !== entryRefKey(normalizedParentRef)) {
          throw new Error('The matched entry was re-parented before saving.');
        }
        if (matched.franchise && matched.franchise.role !== 'parent' && matched.franchise.role !== 'child') {
          throw new Error('The matched entry has an invalid series role.');
        }
      }
    }
    const resolvedGroupId = parent.franchise?.groupId || groupId;
    if (typeof resolvedGroupId !== 'string' || !resolvedGroupId) throw new Error('A stable series group ID is required.');
    let parentAfter = parent.franchise ? parent : {
      ...parent,
      franchise: { role: 'parent', groupId: resolvedGroupId, parentRef: null, promotedFromStandalone: true }
    };
    const childEntry = {
      ...child.entry,
      id: childRef.itemId,
      franchise: {
        role: 'child', groupId: resolvedGroupId, parentRef: normalizedParentRef,
        relationship: evidence
      }
    };
    if (!childEntry.title || childEntry.id === parent.id && childRef.scope === normalizedParentRef.scope && childRef.containerId === normalizedParentRef.containerId) {
      throw new Error('The selected child is invalid or duplicates its parent.');
    }
    const childContainer = beforeContainers.find(c => c.scope === childRef.scope && c.containerId === childRef.containerId);
    if (!childContainer) throw new Error('The selected destination no longer exists.');
    if (childContainer.items.some(item => String(item.id) === childRef.itemId)) throw new Error('An item with this ID already exists in the destination.');
    if (findDuplicateMedia(childEntry, childContainer.items.filter(item => listIdentity(childRef, item) === destination))) {
      throw new Error('This provider item is already in the destination.');
    }

    const currentMembers = childContainer.items.filter(item => listIdentity(childRef, item) === destination)
      .filter(item => item === parent || (item.franchise?.role === 'child'
        && item.franchise.groupId === resolvedGroupId
        && entryRefKey(item.franchise.parentRef) === entryRefKey(normalizedParentRef)));
    const keys = new Set([...currentMembers, childEntry].map(item => animeFranchiseIdentity(item)?.franchiseKey).filter(Boolean));
    if (keys.size > 1) throw new Error('The verified franchise identity changed. Retry grouping.');
    if (releaseEvidence || continuationProof) {
      const expectedIdentities = [...currentMembers.flatMap(getProviderTypedIdentities), ...getProviderTypedIdentities(childEntry)];
      if (releaseEvidence) {
        const validation = validateFranchiseReleaseEvidence(releaseEvidence, expectedIdentities);
        if (!validation.valid || !validation.fresh) throw new Error('The provider release evidence is incomplete, stale, or unrelated to this series.');
        if (shouldReplaceFranchiseReleaseEvidence(parentAfter.franchise.releaseEvidence, releaseEvidence, expectedIdentities)) {
          parentAfter = { ...parentAfter, franchise: { ...parentAfter.franchise, releaseEvidence } };
        }
      }
      if (continuationProof) {
        const prior = parentAfter.franchise.continuationProof;
        const anchors = franchiseContinuationAnchors(parent, [...currentMembers.filter(item => item !== parent), childEntry]);
        const existing = validateFranchiseContinuationProof(prior, anchors);
        if (validateFranchiseContinuationProof(continuationProof, anchors).fresh
          && (!existing.valid || Date.parse(continuationProof.observedAt) > Date.parse(prior.invalidatedAt || prior.observedAt))) {
          parentAfter = { ...parentAfter, franchise: { ...parentAfter.franchise, continuationProof } };
        }
      }
    }

    const afterContainers = cloneContainers(beforeContainers);
    setContainerItems(afterContainers, normalizedParentRef, current => current ? { ...current, franchise: parentAfter.franchise } : null);
    setContainerItems(afterContainers, childRef, () => childEntry);
    if (!validateFranchiseHierarchy(afterContainers).valid) throw new Error('The proposed series hierarchy is invalid; no data was changed.');

    const changes = [{ action: 'insert', ref: childRef, entry: childEntry }];
    if (JSON.stringify(parent.franchise ?? null) !== JSON.stringify(parentAfter.franchise ?? null)) {
      changes.push({ action: 'franchise', ref: normalizedParentRef, beforeFranchise: parent.franchise ?? null, afterFranchise: parentAfter.franchise });
    }
    const { before, after } = serializeChangedStores(storage, beforeContainers, afterContainers, changes);
    const journal = {
      format: 'abiss-franchise-operation', version: JOURNAL_VERSION, operationId: opId,
      appId, accountId: accountId || null, kind: 'group-add', state: 'prepared',
      parentRef: normalizedParentRef, childRef, groupId: resolvedGroupId,
      affectedRefs: changes.map(change => change.ref), changes
    };
    validateFranchiseJournal(journal, { appId, accountId });
    storage.setItem(FRANCHISE_JOURNAL_KEY, JSON.stringify(journal));
    if (storage.getItem(FRANCHISE_JOURNAL_KEY) === null) throw new Error('Could not persist the series operation journal; no records were changed.');

    const attempted = [];
    try {
      for (const [key, value] of after) {
        attempted.push(key);
        writeKey(storage, key, value);
        journal.state = `applied:${key}`;
        storage.setItem(FRANCHISE_JOURNAL_KEY, JSON.stringify(journal));
      }
      const committed = loadContainers(storage);
      if (!validateFranchiseHierarchy(committed).valid || itemFor(committed, childRef).franchise?.groupId !== resolvedGroupId) {
        throw new Error('The committed series could not be verified.');
      }
      storage.removeItem(FRANCHISE_JOURNAL_KEY);
      return { operationId: opId, parentRef: normalizedParentRef, childRef, groupId: resolvedGroupId };
    } catch (error) {
      const rollbackErrors = [];
      for (const key of attempted.reverse()) {
        try {
          const current = storage.getItem(key);
          if (current === after.get(key)) writeKey(storage, key, before.get(key));
          else if (current !== before.get(key)) throw new Error(`Conflicting newer data found in ${key}; rollback was not applied.`);
        } catch (rollbackError) { rollbackErrors.push(rollbackError); }
      }
      if (!rollbackErrors.length) {
        try { storage.removeItem(FRANCHISE_JOURNAL_KEY); }
        catch (rollbackError) { rollbackErrors.push(rollbackError); }
      }
      if (rollbackErrors.length) {
        throw new AggregateError([error, ...rollbackErrors], `Series operation failed and recovery is required: ${rollbackErrors.map(e => e.message).join('; ')}`);
      }
      throw error;
    }
  });
}

export async function commitLocalFranchiseUngroup({
  storage, appId, accountId = null, childRef, operationId,
  withLock = async operation => operation()
}) {
  if (!storage || !appId || !childRef) throw new TypeError('Storage, app ID and child reference are required.');
  const normalizedChildRef = createEntryRef(childRef.scope, childRef.containerId, childRef.itemId);
  const opId = operationId || globalThis.crypto?.randomUUID?.() || `op_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  return withLock(async () => {
    if (storage.getItem(FRANCHISE_JOURNAL_KEY) !== null) throw new Error('A previous series operation needs recovery first.');
    const beforeContainers = loadContainers(storage);
    if (!validateFranchiseHierarchy(beforeContainers).valid) throw new Error('Existing series references are invalid; no data was changed.');
    const child = itemFor(beforeContainers, normalizedChildRef);
    const relation = child.franchise;
    if (relation?.role !== 'child') throw new Error('This entry is not a valid series child.');
    const parentRef = createEntryRef(relation.parentRef?.scope, relation.parentRef?.containerId, relation.parentRef?.itemId);
    const parent = itemFor(beforeContainers, parentRef);
    const otherChildren = beforeContainers.flatMap(container => container.items.map(item => ({ container, item })))
      .filter(({ container, item }) => item.franchise?.role === 'child'
        && item.franchise.groupId === relation.groupId
        && entryRefKey(item.franchise.parentRef) === entryRefKey(parentRef)
        && !(container.scope === normalizedChildRef.scope && container.containerId === normalizedChildRef.containerId && item.id === normalizedChildRef.itemId));
    const childAfter = { ...child, groupingIndependent: true };
    delete childAfter.franchise;
    const sameList = listIdentity(normalizedChildRef, child) === listIdentity(parentRef, parent);
    const parentAfterFranchise = sameList && parent.franchise?.promotedFromStandalone && otherChildren.length === 0 ? null : parent.franchise;
    const afterContainers = cloneContainers(beforeContainers);
    setContainerItems(afterContainers, normalizedChildRef, () => childAfter);
    const changes = [{ action: 'franchise', ref: normalizedChildRef, beforeFranchise: relation, afterFranchise: null }];
    if (parentAfterFranchise === null) {
      setContainerItems(afterContainers, parentRef, current => {
        const next = { ...current };
        delete next.franchise;
        return next;
      });
      changes.push({ action: 'franchise', ref: parentRef, beforeFranchise: parent.franchise, afterFranchise: null });
    }
    if (!validateFranchiseHierarchy(afterContainers).valid) throw new Error('Ungrouping would leave an invalid franchise; no data was changed.');
    const { before, after } = serializeChangedStores(storage, beforeContainers, afterContainers, changes);
    const journal = {
      format: 'abiss-franchise-operation', version: JOURNAL_VERSION, operationId: opId,
      appId, accountId: accountId || null, kind: 'ungroup', state: 'prepared',
      parentRef, childRef: normalizedChildRef, groupId: relation.groupId,
      affectedRefs: changes.map(change => change.ref), changes
    };
    validateFranchiseJournal(journal, { appId, accountId });
    storage.setItem(FRANCHISE_JOURNAL_KEY, JSON.stringify(journal));
    if (storage.getItem(FRANCHISE_JOURNAL_KEY) === null) throw new Error('Could not persist the series operation journal; no records were changed.');
    const attempted = [];
    try {
      for (const [key, value] of after) {
        attempted.push(key);
        writeKey(storage, key, value);
        journal.state = `applied:${key}`;
        storage.setItem(FRANCHISE_JOURNAL_KEY, JSON.stringify(journal));
      }
      if (!validateFranchiseHierarchy(loadContainers(storage)).valid) throw new Error('The ungrouped records could not be verified.');
      storage.removeItem(FRANCHISE_JOURNAL_KEY);
      return { operationId: opId, childRef: normalizedChildRef, parentRef };
    } catch (error) {
      const rollbackErrors = [];
      for (const key of attempted.reverse()) {
        try {
          const current = storage.getItem(key);
          if (current === after.get(key)) writeKey(storage, key, before.get(key));
          else if (current !== before.get(key)) throw new Error(`Conflicting newer data found in ${key}; rollback was not applied.`);
        } catch (rollbackError) { rollbackErrors.push(rollbackError); }
      }
      if (!rollbackErrors.length) {
        try { storage.removeItem(FRANCHISE_JOURNAL_KEY); }
        catch (rollbackError) { rollbackErrors.push(rollbackError); }
      }
      if (rollbackErrors.length) throw new AggregateError([error, ...rollbackErrors], `Ungroup failed and recovery is required: ${rollbackErrors.map(e => e.message).join('; ')}`);
      throw error;
    }
  });
}

export async function recoverLocalFranchiseJournal({ storage, appId, accountId = null, withLock = async operation => operation() } = {}) {
  if (!storage) throw new TypeError('Storage is required to recover a series operation.');
  return withLock(async () => {
    const raw = storage.getItem(FRANCHISE_JOURNAL_KEY);
    if (raw === null) return { status: 'none' };
    const journal = validateFranchiseJournal(raw, { appId, accountId });
    if (journal.kind === 'store-transaction') {
      for (const change of journal.storeChanges) {
        const current = storage.getItem(change.key);
        if (current !== change.before && current !== change.after) {
          throw new Error(`Recovery found conflicting newer data in ${change.key}; the journal was preserved.`);
        }
      }
      for (const change of [...journal.storeChanges].reverse()) {
        if (storage.getItem(change.key) === change.after) writeKey(storage, change.key, change.before);
      }
      storage.removeItem(FRANCHISE_JOURNAL_KEY);
      return { status: 'rolled-back', operationId: journal.operationId };
    }
    if (journal.kind === 'ungroup') {
      const containers = loadContainers(storage);
      const child = itemFor(containers, journal.childRef);
      if (child.franchise?.role === 'child') {
        if (child.franchise.groupId !== journal.groupId || entryRefKey(child.franchise.parentRef) !== entryRefKey(journal.parentRef)) {
          throw new Error('The child changed during ungroup recovery; the journal was preserved.');
        }
        storage.removeItem(FRANCHISE_JOURNAL_KEY);
        return { status: 'rolled-back', operationId: journal.operationId };
      }
      const parent = itemFor(containers, journal.parentRef);
      const remaining = containers.flatMap(container => container.items)
        .some(item => item.franchise?.role === 'child' && item.franchise.groupId === journal.groupId
          && entryRefKey(item.franchise.parentRef) === entryRefKey(journal.parentRef));
      const promotion = journal.changes.find(change => entryRefKey(change.ref) === entryRefKey(journal.parentRef));
      if (promotion && !remaining && parent.franchise?.promotedFromStandalone) {
        const refreshed = loadContainers(storage);
        setContainerItems(refreshed, journal.parentRef, current => {
          const next = { ...current };
          if (promotion.beforeFranchise === null) delete next.franchise;
          else next.franchise = promotion.beforeFranchise;
          return next;
        });
        const { after } = serializeChangedStores(storage, containers, refreshed, [promotion]);
        writeKey(storage, storeKeyFor(journal.parentRef.scope), after.get(storeKeyFor(journal.parentRef.scope)));
      }
      if (!validateFranchiseHierarchy(loadContainers(storage)).valid) throw new Error('Ungroup recovery found an invalid hierarchy; the journal was preserved.');
      storage.removeItem(FRANCHISE_JOURNAL_KEY);
      return { status: 'completed', operationId: journal.operationId };
    }
    if (journal.kind !== 'group-add') return { status: 'unsupported', operationId: journal.operationId };
    const containers = loadContainers(storage);
    const childMatches = resolveEntryRef(containers, journal.childRef);
    if (childMatches.status === 'ambiguous') throw new Error('Recovery found duplicate child IDs; the journal was preserved.');
    const childExists = childMatches.status === 'found';
    if (!childExists) {
      const parentMatches = resolveEntryRef(containers, journal.parentRef);
      if (parentMatches.status !== 'found') throw new Error('Recovery cannot safely resolve the parent; the journal was preserved.');
      const parent = parentMatches.matches[0].item;
      const promotion = journal.changes.find(change => change.action === 'franchise');
      if (promotion && JSON.stringify(parent.franchise ?? null) === JSON.stringify(promotion.afterFranchise)) {
        const hasOtherChildren = containers.flatMap(container => container.items).some(item => (
          item.franchise?.role === 'child' && item.franchise.groupId === journal.groupId
          && entryRefKey(item.franchise.parentRef) === entryRefKey(journal.parentRef)
        ));
        if (hasOtherChildren && promotion.beforeFranchise === null) throw new Error('The child is missing but other entries use this new group; the journal was preserved for manual recovery.');
        const freshContainers = loadContainers(storage);
        setContainerItems(freshContainers, journal.parentRef, current => {
          const next = { ...current };
          if (promotion.beforeFranchise === null) delete next.franchise;
          else next.franchise = promotion.beforeFranchise;
          return next;
        });
        const { before, after } = serializeChangedStores(storage, containers, freshContainers, [promotion]);
        const key = storeKeyFor(journal.parentRef.scope);
        if (storage.getItem(key) !== before.get(key)) throw new Error('The parent changed during rollback; the journal was preserved.');
        writeKey(storage, key, after.get(key));
      } else if (promotion && JSON.stringify(parent.franchise ?? null) !== JSON.stringify(promotion.beforeFranchise)) {
        throw new Error('The parent changed during recovery; the journal was preserved.');
      }
      storage.removeItem(FRANCHISE_JOURNAL_KEY);
      return { status: 'rolled-back', operationId: journal.operationId };
    }
    const child = childMatches.matches[0].item;
    if (child.franchise?.groupId !== journal.groupId || entryRefKey(child.franchise.parentRef) !== entryRefKey(journal.parentRef)) {
      throw new Error('Recovery found a conflicting child record; the journal was preserved.');
    }
    const promotion = journal.changes.find(change => change.action === 'franchise');
    if (promotion) {
      const parent = itemFor(containers, journal.parentRef);
      const currentFranchise = parent.franchise ?? null;
      if (JSON.stringify(currentFranchise) === JSON.stringify(promotion.beforeFranchise)) {
        const key = storeKeyFor(journal.parentRef.scope);
        const store = parseJson(storage.getItem(key) || (key === 'mv_wishlist_store' ? '{}' : '[]'), key);
        const freshContainers = loadContainers(storage);
        setContainerItems(freshContainers, journal.parentRef, current => ({ ...current, franchise: promotion.afterFranchise }));
        const { after } = serializeChangedStores(storage, containers, freshContainers, [{ action: 'franchise', ref: journal.parentRef }]);
        writeKey(storage, key, after.get(key));
        void store;
      } else if (JSON.stringify(currentFranchise) !== JSON.stringify(promotion.afterFranchise)) {
        throw new Error('The parent changed during recovery; the journal was preserved.');
      }
    }
    if (!validateFranchiseHierarchy(loadContainers(storage)).valid) throw new Error('Recovered hierarchy validation failed; the journal was preserved.');
    storage.removeItem(FRANCHISE_JOURNAL_KEY);
    return { status: 'completed', operationId: journal.operationId };
  });
}

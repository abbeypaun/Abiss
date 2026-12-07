import { getProviderIdentities, listIdentity, providerIdentityMatches, validateFranchiseHierarchy } from './franchise-model.mjs';

function validItem(item) {
  return item && typeof item === 'object' && !Array.isArray(item)
    && typeof item.id === 'string' && item.id.trim()
    && typeof item.title === 'string' && item.title.trim();
}

export function prepareLegacyLibraryImport(currentItems, importedItems, containers = []) {
  if (!Array.isArray(currentItems) || !Array.isArray(importedItems)) throw new TypeError('Library import must be a JSON array.');
  if (importedItems.some(item => !validItem(item))) throw new Error('Every imported media entry must have a string ID and title.');

  const ids = new Set();
  for (const item of importedItems) {
    if (ids.has(item.id)) throw new Error(`The import contains duplicate item ID ${item.id}.`);
    ids.add(item.id);
    if (Object.hasOwn(item, 'franchise') && item.franchise !== null
      && (!item.franchise || typeof item.franchise !== 'object' || Array.isArray(item.franchise))) {
      throw new Error(`Imported series metadata for ${item.id} is invalid.`);
    }
  }

  const currentById = new Map();
  for (const item of currentItems) {
    if (!validItem(item)) throw new Error('The existing library contains an invalid entry; import was not applied.');
    if (currentById.has(item.id)) throw new Error(`Existing item ID ${item.id} is ambiguous; import was not applied.`);
    currentById.set(item.id, item);
  }
  const stagedById = new Map(currentItems.map(item => [item.id, item]));
  for (const imported of importedItems) {
    const existing = currentById.get(imported.id);
    const staged = { ...(existing || {}), ...imported };
    if (existing?.franchise && (imported.franchise == null)) staged.franchise = existing.franchise;
    stagedById.set(staged.id, staged);
  }
  const stagedItems = [...stagedById.values()];

  const identities = new Map();
  for (const item of stagedItems) {
    for (const identity of getProviderIdentities(item)) {
      const key = JSON.stringify([listIdentity({ scope: 'library' }, item), identity.provider, identity.providerId]);
      const matches = identities.get(key) || [];
      const prior = matches.find(saved => providerIdentityMatches(saved.identity, identity));
      if (prior) throw new Error(`Provider identity ${identity.provider}:${identity.providerId} is duplicated by ${prior.id} and ${item.id}.`);
      matches.push({ identity, id: item.id });
      identities.set(key, matches);
    }
  }

  const stagedContainers = containers.map(container => container.scope === 'library' && container.containerId === 'primary'
    ? { ...container, items: stagedItems }
    : container);
  if (!stagedContainers.some(container => container.scope === 'library' && container.containerId === 'primary')) {
    stagedContainers.push({ scope: 'library', containerId: 'primary', items: stagedItems });
  }
  const hierarchy = validateFranchiseHierarchy(stagedContainers);
  if (!hierarchy.valid) throw new Error(`The import would create or preserve an invalid series hierarchy (${hierarchy.issues[0]?.code || 'unknown issue'}); no data was changed.`);
  return stagedItems;
}

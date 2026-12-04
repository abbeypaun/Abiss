/* Provider- and category-independent primitives for future franchise grouping. */
export const MEDIA_TYPE_PRESETS = Object.freeze([
  { id: 'anime', label: 'Anime' }, { id: 'tv-show', label: 'TV Show' },
  { id: 'movie', label: 'Movie' }, { id: 'book', label: 'Book' },
  { id: 'game', label: 'Game' }, { id: 'manga', label: 'Manga' },
  { id: 'light-novel', label: 'Light Novel' }, { id: 'visual-novel', label: 'Visual Novel' },
  { id: 'comic', label: 'Comic' }, { id: 'webtoon', label: 'Webtoon' },
  { id: 'audiobook', label: 'Audiobook' }, { id: 'unspecified', label: 'Unspecified' }
]);

const PRESET_TYPE_IDS = new Set(MEDIA_TYPE_PRESETS.map(type => type.id));
const UNIT_ALIASES = Object.freeze({
  ep: 'episodes', episode: 'episodes', episodes: 'episodes',
  ch: 'chapters', chapter: 'chapters', chapters: 'chapters',
  vol: 'volumes', volume: 'volumes', volumes: 'volumes',
  pg: 'pages', page: 'pages', pages: 'pages',
  hr: 'hours', hrs: 'hours', hour: 'hours', hours: 'hours',
  '%': 'percent', percent: 'percent', lvl: 'levels', level: 'levels', levels: 'levels',
  unit: 'items', units: 'items', item: 'items', items: 'items', unspecified: 'unspecified'
});
const ADDITIVE_PROGRESS_UNITS = new Set(['episodes', 'chapters', 'volumes', 'pages', 'hours', 'items']);
const RELEASE_STATES = new Set(['FINISHED', 'RELEASING', 'NOT_YET_RELEASED', 'HIATUS', 'CANCELLED', 'CANCELED']);
const RELEASE_EVIDENCE_TTL_MS = 24 * 60 * 60 * 1000;

export function getProgressAggregationMode(unit) {
  if (unit?.aggregationMode === 'sum' || unit?.aggregationMode === 'per-entry') return unit.aggregationMode;
  return ADDITIVE_PROGRESS_UNITS.has(String(unit?.id || '')) ? 'sum' : 'per-entry';
}

export function slugIdentifier(value) {
  return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'custom';
}

export function createCustomMediaType(label, existingTypes = []) {
  const cleanLabel = String(label || '').trim();
  if (!cleanLabel) throw new TypeError('A custom media type label is required.');
  const existing = existingTypes.map(value => value?.mediaType || value).filter(Boolean);
  const sameLabel = existing.find(type => typeof type === 'object' && type.label?.toLowerCase() === cleanLabel.toLowerCase());
  if (sameLabel?.id) return { id: sameLabel.id, label: sameLabel.label };
  const used = new Set([...PRESET_TYPE_IDS, ...existing.map(type => typeof type === 'string' ? type : type.id).filter(Boolean)]);
  const base = `custom:${slugIdentifier(cleanLabel)}`;
  let id = base, suffix = 2;
  while (used.has(id)) id = `${base}-${suffix++}`;
  return { id, label: cleanLabel };
}

export function normalizeProgressUnit(value, label = '', existingUnits = []) {
  if (value && typeof value === 'object' && typeof value.id === 'string' && value.id) {
    const unit = { id: value.id, label: String(value.label ?? label ?? value.id) };
    if (value.aggregationMode === 'sum' || value.aggregationMode === 'per-entry') unit.aggregationMode = value.aggregationMode;
    return unit;
  }
  const cleanLabel = String(label || value || '').trim();
  if (!cleanLabel) return { id: 'unspecified', label: '' };
  const preset = UNIT_ALIASES[cleanLabel.toLowerCase()];
  if (preset) return { id: preset, label: cleanLabel, aggregationMode: getProgressAggregationMode({ id: preset }) };
  const existing = existingUnits.map(unit => unit?.progressUnit || unit).filter(Boolean);
  const sameLabel = existing.find(unit => typeof unit === 'object' && unit.label?.toLowerCase() === cleanLabel.toLowerCase());
  if (sameLabel?.id) return normalizeProgressUnit(sameLabel);
  const used = new Set(existing.map(unit => typeof unit === 'string' ? unit : unit.id).filter(Boolean));
  const base = `custom:${slugIdentifier(cleanLabel)}`;
  let id = base, suffix = 2;
  while (used.has(id)) id = `${base}-${suffix++}`;
  return { id, label: cleanLabel, aggregationMode: 'per-entry' };
}

function finiteNonNegative(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function deriveFranchiseProgress(items = []) {
  const grouped = new Map();
  const issues = [];
  const seenRefs = new Set();
  items.forEach((entry, index) => {
    const item = entry?.item || entry;
    const ref = entry?.ref;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      issues.push({ code: 'invalid-member', index });
      return;
    }
    if (ref) {
      let refKey;
      try { refKey = entryRefKey(ref); }
      catch { issues.push({ code: 'invalid-member-reference', index }); return; }
      if (seenRefs.has(refKey)) { issues.push({ code: 'duplicate-member-reference', index, ref }); return; }
      seenRefs.add(refKey);
    }
    const rawUnit = item.progressUnit;
    const unitId = typeof rawUnit?.id === 'string' && rawUnit.id ? rawUnit.id : 'unspecified';
    const unitLabel = String(rawUnit?.label || unitId);
    const mode = unitId === 'unspecified' ? 'per-entry' : getProgressAggregationMode(rawUnit);
    const key = unitId;
    const bucket = grouped.get(key) || { unitId, unitLabel, modes: new Set(), entries: [] };
    bucket.modes.add(mode);
    bucket.entries.push({ item, ref, index });
    grouped.set(key, bucket);
  });

  const buckets = [];
  for (const group of grouped.values()) {
    const additive = group.modes.size === 1 && group.modes.has('sum') && group.unitId !== 'percent' && group.unitId !== 'levels' && group.unitId !== 'unspecified';
    if (group.modes.size > 1) issues.push({ code: 'conflicting-aggregation-mode', unitId: group.unitId });
    const members = additive ? [group.entries] : group.entries.map(entry => [entry]);
    for (const entries of members) {
      let currentSum = 0, knownTotal = 0, invalidCount = 0, unknownTotalCount = 0;
      for (const { item } of entries) {
        if (finiteNonNegative(item.current)) currentSum += item.current;
        else invalidCount++;
        if (item.total === null || item.total === undefined) unknownTotalCount++;
        else if (finiteNonNegative(item.total)) knownTotal += item.total;
        else { invalidCount++; unknownTotalCount++; }
        if (finiteNonNegative(item.current) && finiteNonNegative(item.total) && item.current > item.total) invalidCount++;
      }
      const allTotalsKnown = unknownTotalCount === 0;
      const total = allTotalsKnown ? knownTotal : null;
      const completeValues = invalidCount === 0;
      const percentage = additive && completeValues && total > 0
        ? Math.min(100, (currentSum / total) * 100)
        : null;
      buckets.push({
        unitId: group.unitId,
        unitLabel: group.unitLabel,
        aggregationMode: additive ? 'sum' : 'per-entry',
        current: completeValues ? currentSum : null,
        knownCurrent: currentSum,
        total,
        knownTotal,
        allTotalsKnown,
        memberCount: entries.length,
        unknownTotalCount,
        invalidCount,
        percentage,
        members: entries.map(({ item, ref, index }) => ({ title: String(item.title || 'Untitled'), ref: ref || null, index,
          current: finiteNonNegative(item.current) ? item.current : null,
          total: item.total === null || item.total === undefined || !finiteNonNegative(item.total) ? null : item.total }))
      });
    }
  }
  buckets.sort((a, b) => a.unitId.localeCompare(b.unitId) || String(a.members[0]?.title || '').localeCompare(String(b.members[0]?.title || '')));
  return { buckets, issues };
}

function evidenceIdentityKey(value) {
  return `${String(value?.provider || '').toLowerCase()}:${String(value?.providerType || '').toUpperCase()}:${String(value?.providerId || '')}`;
}

export function validateFranchiseReleaseEvidence(value, expectedIdentities = [], now = Date.now()) {
  const fail = reason => ({ valid: false, fresh: false, reason, reachableNodes: [] });
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.schemaVersion !== 1
    || !value.root || !value.root.provider || !value.root.providerType || !value.root.providerId
    || !Array.isArray(value.nodes) || !Array.isArray(value.edges) || !Array.isArray(value.observations)
    || typeof value.graphComplete !== 'boolean') return fail('invalid-evidence');
  const observedAt = Date.parse(value.observedAt || '');
  const freshUntil = Date.parse(value.freshUntil || '');
  if (!Number.isFinite(observedAt) || !Number.isFinite(freshUntil) || freshUntil <= observedAt) return fail('invalid-timestamps');
  if (!Array.isArray(value.issues) || value.graphComplete && value.issues.length) return fail('inconsistent-completeness');
  const expected = new Set(expectedIdentities.map(identity => evidenceIdentityKey(identity)));
  const rootKey = evidenceIdentityKey(value.root);
  if (!expected.has(rootKey)) return fail('root-not-in-franchise');
  const nodes = new Map();
  for (const node of value.nodes) {
    if (!node || !node.provider || !node.providerType || !node.providerId) return fail('invalid-node');
    nodes.set(evidenceIdentityKey(node), node);
  }
  if (!nodes.has(rootKey)) return fail('missing-root-node');
  const adjacency = new Map();
  for (const edge of value.edges) {
    if (!edge || !edge.source || !edge.target || !edge.source.providerId || !edge.target.providerId) return fail('invalid-edge');
    if (!['automatic', 'confirmation', 'excluded'].includes(edge.policy)) return fail('invalid-edge-policy');
    if (edge.policy !== 'automatic') continue;
    const source = evidenceIdentityKey(edge.source), target = evidenceIdentityKey(edge.target);
    if (!nodes.has(source) || !nodes.has(target)) return fail('edge-node-mismatch');
    const targets = adjacency.get(source) || new Set();
    targets.add(target);
    adjacency.set(source, targets);
  }
  if (value.franchiseStatus !== undefined) {
    const terminal = value.franchiseStatus;
    const provenance = terminal?.provenance;
    if (!terminal || terminal.status !== 'OVER' || terminal.scope !== 'franchise'
      || !terminal.provider || terminal.provider !== value.provider || !provenance
      || typeof provenance !== 'object' || !(provenance.source || provenance.sourceId)
      || !Number.isFinite(Date.parse(provenance.observedAt || ''))) return fail('invalid-franchise-status-provenance');
  }
  const reachable = new Set([rootKey]);
  const queue = [rootKey];
  // Provider relation direction describes story order, not membership reachability.
  // A verified automatic edge connects both entries for franchise evidence.
  const undirected = new Map();
  for (const [source, targets] of adjacency) for (const target of targets) {
    const reverse = undirected.get(target) || new Set(); reverse.add(source); undirected.set(target, reverse);
    const forward = undirected.get(source) || new Set(); forward.add(target); undirected.set(source, forward);
  }
  while (queue.length) for (const target of undirected.get(queue.shift()) || []) if (!reachable.has(target)) { reachable.add(target); queue.push(target); }
  if ([...expected].some(key => key.startsWith(`${String(value.provider || '').toLowerCase()}:`) && !reachable.has(key))) return fail('missing-franchise-member');
  const observationByKey = new Map();
  for (const observation of value.observations) {
    const observed = Date.parse(observation?.observedAt || ''), expires = Date.parse(observation?.expiresAt || '');
    if (!observation || !Number.isFinite(observed) || !Number.isFinite(expires) || expires <= observed) return fail('invalid-observation');
    observationByKey.set(evidenceIdentityKey(observation), observation);
  }
  if ([...reachable].some(key => !observationByKey.has(key))) return fail('missing-node-observation');
  const reachableObservations = [...reachable].map(key => observationByKey.get(key));
  const expectedObservedAt = Math.min(...reachableObservations.map(observation => Date.parse(observation.observedAt)));
  const expectedFreshUntil = Math.min(...reachableObservations.map(observation => Math.min(
    Date.parse(observation.expiresAt), Date.parse(observation.observedAt) + RELEASE_EVIDENCE_TTL_MS
  )));
  if (observedAt !== expectedObservedAt || freshUntil !== expectedFreshUntil) return fail('inconsistent-freshness-window');
  const fresh = value.graphComplete && freshUntil > now;
  return { valid: true, fresh, reason: fresh ? null : value.graphComplete ? 'stale-evidence' : 'incomplete-graph', reachableNodes: [...reachable].map(key => nodes.get(key)) };
}

export function getProviderTypedIdentities(item) {
  const raw = getProviderIdentities(item);
  return raw.map(identity => {
    const metadata = (Array.isArray(item?.providerMetadata) ? item.providerMetadata : [])
      .find(source => String(source?.provider || '').toLowerCase() === identity.provider
        && String(source?.externalId ?? source?.malId ?? '') === identity.providerId);
    return { ...identity, providerType: String(item?.providerType || metadata?.providerType || '').toUpperCase() };
  }).filter(identity => identity.providerType);
}

export function buildFranchiseReleaseEvidence(graph, { now = Date.now(), rootIdentity = null } = {}) {
  if (!graph?.complete || !graph.root || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges) || !graph.observations) return null;
  const preferredKey = rootIdentity ? evidenceIdentityKey(rootIdentity) : null;
  const root = preferredKey ? graph.nodes.find(node => evidenceIdentityKey(node) === preferredKey) : null;
  const evidenceRoot = root || graph.nodes.find(node => evidenceIdentityKey(node) === evidenceIdentityKey(graph.root)) || graph.root;
  const observations = Object.values(graph.observations).filter(observation => {
    const observed = Date.parse(observation?.observedAt || ''), expires = Date.parse(observation?.expiresAt || '');
    return observation?.provider && observation?.providerType && observation?.providerId
      && Number.isFinite(observed) && Number.isFinite(expires) && expires > observed;
  });
  const reachableKeys = new Set([evidenceIdentityKey(evidenceRoot)]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const edge of graph.edges) {
      if (edge?.policy !== 'automatic' || !edge.source || !edge.target) continue;
      const source = evidenceIdentityKey(edge.source), target = evidenceIdentityKey(edge.target);
      if (reachableKeys.has(source) && !reachableKeys.has(target)) { reachableKeys.add(target); changed = true; }
      if (reachableKeys.has(target) && !reachableKeys.has(source)) { reachableKeys.add(source); changed = true; }
    }
  }
  if (!reachableKeys.has(evidenceIdentityKey(graph.root))) return null;
  const reachable = graph.nodes.filter(node => reachableKeys.has(evidenceIdentityKey(node)));
  const observedKeys = new Set(observations.map(evidenceIdentityKey));
  if (!reachable.length || reachable.some(node => !observedKeys.has(evidenceIdentityKey(node)))) return null;
  const reachableObservations = observations.filter(item => reachableKeys.has(evidenceIdentityKey(item)));
  const observedAt = Math.min(...reachableObservations.map(item => Date.parse(item.observedAt)));
  const freshUntil = Math.min(...reachableObservations.map(item => Math.min(
    Date.parse(item.expiresAt), Date.parse(item.observedAt) + RELEASE_EVIDENCE_TTL_MS
  )));
  if (!Number.isFinite(observedAt) || !Number.isFinite(freshUntil) || freshUntil <= observedAt || freshUntil <= now) return null;
  return {
    schemaVersion: 1,
    provider: 'anilist',
    root: { provider: evidenceRoot.provider, providerType: evidenceRoot.providerType, providerId: String(evidenceRoot.providerId) },
    observedAt: new Date(observedAt).toISOString(),
    freshUntil: new Date(freshUntil).toISOString(),
    graphComplete: true,
    nodes: reachable.map(node => ({
      provider: String(node.provider), providerType: String(node.providerType).toUpperCase(), providerId: String(node.providerId),
      mediaType: node.mediaType || null, format: node.format || null, releaseStatus: String(node.releaseStatus || 'UNKNOWN').toUpperCase()
    })),
    edges: graph.edges.filter(edge => edge?.source && edge?.target).map(edge => ({
      source: { provider: String(edge.source.provider), providerType: String(edge.source.providerType).toUpperCase(), providerId: String(edge.source.providerId) },
      target: { provider: String(edge.target.provider), providerType: String(edge.target.providerType).toUpperCase(), providerId: String(edge.target.providerId) },
      relationType: String(edge.rawRelationType || ''), direction: String(edge.direction || ''), policy: String(edge.policy || 'excluded'),
      provenance: edge.provenance || null
    })),
    observations: reachableObservations,
    issues: []
  };
}

export function shouldReplaceFranchiseReleaseEvidence(current, next, expectedIdentities = [], now = Date.now()) {
  const incoming = validateFranchiseReleaseEvidence(next, expectedIdentities, now);
  if (!incoming.valid || !incoming.fresh) return false;
  const existing = validateFranchiseReleaseEvidence(current, expectedIdentities, now);
  if (!existing.valid || !existing.fresh) return true;
  return Date.parse(next.observedAt) > Date.parse(current.observedAt);
}

export function deriveFranchiseOfficialStatus(franchise, expectedIdentities = [], now = Date.now()) {
  const override = franchise?.officialStatusOverride;
  if (['Ongoing', 'Upcoming', 'Over', 'Unknown'].includes(override)) return { status: override, source: 'manual', fresh: true };
  const validation = validateFranchiseReleaseEvidence(franchise?.releaseEvidence, expectedIdentities, now);
  if (!validation.valid || !validation.fresh) return { status: 'Unknown', source: 'automatic', fresh: false, reason: validation.reason };
  const nodes = validation.reachableNodes;
  const statuses = nodes.map(node => String(node.releaseStatus || '').toUpperCase());
  if (!statuses.length || statuses.some(status => !RELEASE_STATES.has(status))) return { status: 'Unknown', source: 'automatic', fresh: true, reason: 'unknown-release-state' };
  if (franchise.releaseEvidence.franchiseStatus?.status === 'OVER'
    && franchise.releaseEvidence.franchiseStatus?.scope === 'franchise'
    && franchise.releaseEvidence.franchiseStatus?.provider
    && franchise.releaseEvidence.franchiseStatus?.provenance) return { status: 'Over', source: 'provider', fresh: true };
  if (statuses.includes('RELEASING')) return { status: 'Ongoing', source: 'provider', fresh: true };
  const nodeByKey = new Map(nodes.map(node => [evidenceIdentityKey(node), node]));
  const hasAnnouncedContinuation = franchise.releaseEvidence.edges.some(edge => edge.policy === 'automatic'
    && edge.relationType === 'SEQUEL'
    && nodeByKey.get(evidenceIdentityKey(edge.source))
    && ['FINISHED', 'RELEASING', 'HIATUS'].includes(String(nodeByKey.get(evidenceIdentityKey(edge.source)).releaseStatus || '').toUpperCase())
    && String(nodeByKey.get(evidenceIdentityKey(edge.target))?.releaseStatus || '').toUpperCase() === 'NOT_YET_RELEASED');
  if (hasAnnouncedContinuation) return { status: 'Ongoing', source: 'provider', fresh: true };
  if (statuses.every(status => status === 'NOT_YET_RELEASED')) return { status: 'Upcoming', source: 'provider', fresh: true };
  return { status: 'Unknown', source: 'automatic', fresh: true, reason: 'franchise-terminal-state-unproven' };
}

export function deriveFranchisePersonalStatus(items = [], releaseEvidence = null, now = Date.now()) {
  const identities = items.flatMap(entry => getProviderTypedIdentities(entry?.item || entry));
  const evidence = validateFranchiseReleaseEvidence(releaseEvidence, identities, now);
  const unreleased = new Set(evidence.valid && evidence.fresh
    ? evidence.reachableNodes.filter(node => String(node.releaseStatus || '').toUpperCase() === 'NOT_YET_RELEASED').map(evidenceIdentityKey)
    : []);
  const released = [];
  let conflicting = false;
  let relevantCount = 0;
  for (const entry of items) {
    const item = entry?.item || entry;
    if (!item || typeof item !== 'object') { conflicting = true; continue; }
    const itemKeys = getProviderTypedIdentities(item).map(evidenceIdentityKey);
    const providerUnreleased = itemKeys.some(key => unreleased.has(key));
    const canonical = item.status === 'In Progress' || item.status === 'Completed' ? item.status : null;
    if (providerUnreleased) {
      if (canonical) conflicting = true;
      else continue;
    }
    relevantCount++;
    if (!canonical) { conflicting = true; continue; }
    if (canonical === 'Completed' && item.statusAutomation?.progressState === 'completed'
      && !item.statusAutomation?.overrides?.status && !item.statusAutomation?.overrides?.seriesStatus) {
      if (!(finiteNonNegative(item.total) && item.total > 0 && finiteNonNegative(item.current) && item.current >= item.total)) {
        conflicting = true;
        continue;
      }
    }
    released.push(canonical);
  }
  if (released.includes('In Progress')) return { status: 'In Progress', available: true, reason: null };
  if (!relevantCount || !released.length || conflicting || released.length !== relevantCount) return { status: null, available: false, reason: conflicting ? 'unclassified-or-conflicting-member' : 'no-released-members' };
  return { status: 'Completed', available: true, reason: null };
}

export function normalizeMediaEntryMetadata(entry, defaults = {}) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new TypeError('A media entry must be an object.');
  const normalized = { ...entry };
  if (!Object.hasOwn(entry, 'mediaType')) normalized.mediaType = defaults.mediaType || { id: 'unspecified', label: 'Unspecified' };
  if (!Object.hasOwn(entry, 'progressUnit')) normalized.progressUnit = defaults.progressUnit || { id: 'unspecified', label: '' };
  return normalized;
}

export function buildEntryPersistenceFields({ category, target, existing, pendingMetadata = {}, defaults = {} }) {
  const fields = { category: String(category || '') };
  if (target?.scope === 'category') fields.targetListId = target.id;
  for (const field of ['mediaType', 'progressUnit']) {
    if (existing && Object.hasOwn(existing, field)) fields[field] = existing[field];
    else if (Object.hasOwn(pendingMetadata, field)) fields[field] = pendingMetadata[field];
    else if (Object.hasOwn(defaults, field)) fields[field] = defaults[field];
  }
  if (!existing && fields.progressUnit && typeof fields.progressUnit === 'object' && !['sum', 'per-entry'].includes(fields.progressUnit.aggregationMode)) {
    const sameDefault = defaults.progressUnit?.id === fields.progressUnit.id && ['sum', 'per-entry'].includes(defaults.progressUnit.aggregationMode);
    fields.progressUnit = { ...fields.progressUnit, aggregationMode: sameDefault ? defaults.progressUnit.aggregationMode : getProgressAggregationMode(fields.progressUnit) };
  }
  if (!Object.hasOwn(fields, 'mediaType')) fields.mediaType = { id: 'unspecified', label: 'Unspecified' };
  if (!Object.hasOwn(fields, 'progressUnit')) fields.progressUnit = { id: 'unspecified', label: '' };
  return fields;
}

export function mergeEditedMediaEntry(existing, updates) {
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) throw new TypeError('An existing media entry is required.');
  if (!updates || typeof updates !== 'object' || Array.isArray(updates)) throw new TypeError('Media entry updates must be an object.');
  const merged = { ...existing, ...updates };
  for (const field of ['mediaType', 'progressUnit']) {
    if (Object.hasOwn(existing, field)) merged[field] = existing[field];
  }
  return merged;
}

export function mergeFranchiseMetadataFields(latest, expectedGroupId, fields, updatedAt) {
  if (!latest || typeof latest !== 'object' || latest.franchise?.role !== 'parent'
    || latest.franchise.groupId !== expectedGroupId) throw new Error('The franchise parent changed before its metadata could be saved.');
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new TypeError('Franchise metadata updates must be an object.');
  const franchise = { ...latest.franchise };
  for (const [field, value] of Object.entries(fields)) {
    if (!['rating', 'officialStatusOverride', 'releaseEvidence'].includes(field)) throw new TypeError(`Unsupported franchise metadata field: ${field}.`);
    if (field === 'rating' && value !== null && (!Number.isInteger(value) || value < 1 || value > 10)) throw new TypeError('Franchise rating must be null or an integer from 1 to 10.');
    if (field === 'officialStatusOverride' && value !== null && !['Ongoing', 'Upcoming', 'Over', 'Unknown'].includes(value)) throw new TypeError('Invalid official franchise status override.');
    if (field === 'releaseEvidence' && (!value || typeof value !== 'object' || Array.isArray(value))) throw new TypeError('Release evidence must be a validated object.');
    if (value === undefined) delete franchise[field];
    else franchise[field] = value;
  }
  return { ...latest, franchise, ...(Number.isFinite(updatedAt) ? { updatedAt } : {}) };
}

export function normalizeRelationshipEvidence(value) {
  if (value == null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Relationship evidence must be an object.');
  const kind = String(value.kind || '').trim();
  const confidence = String(value.confidence || '').trim();
  if (!kind) throw new TypeError('A normalized relationship kind is required.');
  if (!['provider-verified', 'user-confirmed', 'uncertain'].includes(confidence)) throw new TypeError('Invalid relationship confidence.');
  const evidence = Array.isArray(value.evidence) ? value.evidence.map(source => {
    if (!source || typeof source !== 'object' || !source.provider || !source.sourceId || !source.targetId || !source.relationType) {
      throw new TypeError('Each relationship evidence record requires provider, sourceId, targetId and relationType.');
    }
    return {
      ...source,
      provider: String(source.provider),
      sourceId: String(source.sourceId),
      targetId: String(source.targetId),
      relationType: String(source.relationType)
    };
  }) : [];
  return { ...value, kind, confidence, evidence };
}

export function createEntryRef(scope, containerId, itemId) {
  if (!['library', 'custom', 'wishlist'].includes(scope)) throw new TypeError('Invalid entry scope.');
  if (containerId === null || containerId === undefined || String(containerId) === '') throw new TypeError('A stable container ID is required.');
  if (itemId === null || itemId === undefined || String(itemId) === '') throw new TypeError('An item ID is required.');
  return { scope, containerId: String(containerId), itemId: String(itemId) };
}

export function entryRefKey(ref) {
  const valid = createEntryRef(ref?.scope, ref?.containerId, ref?.itemId);
  return `franchise-v1:${JSON.stringify([valid.scope, valid.containerId, valid.itemId])}`;
}

export function collectScopedEntries(containers = []) {
  return containers.flatMap(container => (Array.isArray(container.items) ? container.items : []).map(item => {
    try { return { ref: createEntryRef(container.scope, container.containerId, item?.id), item }; }
    catch { return { ref: null, item, invalidRef: true }; }
  }));
}

export function getProviderIdentities(item) {
  if (!item || typeof item !== 'object') return [];
  const identities = new Map();
  const add = (provider, id) => {
    const cleanProvider = String(provider || '').trim().toLowerCase();
    const cleanId = String(id ?? '').trim();
    if (cleanProvider && cleanId) identities.set(`${cleanProvider}:${cleanId}`, { provider: cleanProvider, providerId: cleanId });
  };
  const ids = item.providerIds && typeof item.providerIds === 'object' ? item.providerIds : {};
  Object.entries(ids).forEach(([provider, id]) => add(provider, id));
  if (item.provider && item.externalId) add(item.provider, item.externalId);
  for (const source of Array.isArray(item.providerMetadata) ? item.providerMetadata : []) {
    if (!source || typeof source !== 'object') continue;
    add(source.provider, source.externalId);
    add('mal', source.malId);
  }
  return [...identities.values()];
}

export function findProviderIdentityMatches(identity, containers = []) {
  const provider = String(identity?.provider || '').trim().toLowerCase();
  const providerId = String(identity?.providerId ?? '').trim();
  if (!provider || !providerId) return { status: 'invalid-identity', matches: [] };
  const matches = collectScopedEntries(containers).filter(({ item }) => getProviderIdentities(item)
    .some(candidate => candidate.provider === provider && candidate.providerId === providerId));
  return { status: matches.length === 0 ? 'missing' : matches.length === 1 ? 'found' : 'ambiguous', matches };
}

export function resolveEntryRef(containers, ref) {
  let key;
  try { key = entryRefKey(ref); } catch { return { status: 'invalid', matches: [] }; }
  const matches = collectScopedEntries(containers).filter(entry => {
    try { return entryRefKey(entry.ref) === key; } catch { return false; }
  });
  return { status: matches.length === 0 ? 'missing' : matches.length === 1 ? 'found' : 'ambiguous', matches };
}

export function validateFranchiseHierarchy(containers = []) {
  const entries = collectScopedEntries(containers);
  const byKey = new Map();
  const issues = [];
  for (const entry of entries) {
    let key;
    try { key = entryRefKey(entry.ref); }
    catch { issues.push({ code: 'invalid-entry-ref' }); continue; }
    const existing = byKey.get(key) || [];
    existing.push(entry);
    byKey.set(key, existing);
  }
  for (const [key, matches] of byKey) if (matches.length > 1) issues.push({ code: 'ambiguous-entry-ref', key });
  const parents = new Map();
  const groupParents = new Map();
  for (const { ref, item } of entries) {
    if (!ref) continue;
    const relation = item.franchise;
    if (!relation) continue;
    const key = entryRefKey(ref);
    if (relation.role !== 'parent' && relation.role !== 'child') {
      issues.push({ code: 'invalid-role', key });
      continue;
    }
    if (typeof relation.groupId !== 'string' || !relation.groupId) issues.push({ code: 'invalid-group-id', key });
    if (relation.role === 'parent') {
      if (relation.parentRef != null) issues.push({ code: 'parent-has-parent', key });
      if (typeof relation.groupId === 'string' && relation.groupId) {
        const groupEntries = groupParents.get(relation.groupId) || [];
        groupEntries.push(key);
        groupParents.set(relation.groupId, groupEntries);
      }
      continue;
    }
    let parentKey;
    try { parentKey = entryRefKey(relation.parentRef); }
    catch { issues.push({ code: 'invalid-parent-ref', key }); continue; }
    if (parentKey === key) { issues.push({ code: 'self-reference', key }); continue; }
    parents.set(key, parentKey);
    const matches = byKey.get(parentKey) || [];
    if (matches.length === 0) { issues.push({ code: 'missing-parent', key, parentKey }); continue; }
    if (matches.length > 1) { issues.push({ code: 'ambiguous-parent', key, parentKey }); continue; }
    const parent = matches[0].item.franchise;
    if (!parent || parent.role !== 'parent' || parent.groupId !== relation.groupId) {
      issues.push({ code: 'invalid-parent-hierarchy', key, parentKey });
      continue;
    }
  }
  for (const [groupId, groupEntries] of groupParents) {
    if (groupEntries.length > 1) issues.push({ code: 'multiple-group-parents', groupId, keys: groupEntries });
  }
  for (const start of parents.keys()) {
    const seen = new Set();
    let cursor = start;
    while (parents.has(cursor)) {
      if (seen.has(cursor)) { issues.push({ code: 'circular-reference', key: start }); break; }
      seen.add(cursor);
      cursor = parents.get(cursor);
    }
  }
  return { valid: issues.length === 0, issues };
}

// Presentation-only projection: storage records remain untouched and scoped refs stay authoritative.
export function deriveFranchiseView(containers = []) {
  const entries = collectScopedEntries(containers);
  const parentByKey = new Map();
  const groups = new Map();
  const childOwners = new Map();
  const parentCounts = new Map();
  const entriesByRef = new Map();
  for (const entry of entries) {
    if (!entry.ref) continue;
    const key = entryRefKey(entry.ref);
    const matches = entriesByRef.get(key) || [];
    matches.push(entry);
    entriesByRef.set(key, matches);
  }
  for (const { item } of entries) {
    const groupId = item?.franchise?.role === 'parent' ? item.franchise.groupId : null;
    if (groupId) parentCounts.set(groupId, (parentCounts.get(groupId) || 0) + 1);
  }
  for (const entry of entries) {
    if (!entry.ref || entry.item?.franchise?.role !== 'parent') continue;
    let key;
    try { key = entryRefKey(entry.ref); } catch { continue; }
    if (entriesByRef.get(key)?.length !== 1) continue;
    const groupId = entry.item.franchise.groupId;
    if (!groupId || parentCounts.get(groupId) !== 1 || groups.has(groupId)) continue;
    const group = { groupId, parentRef: entry.ref, parent: entry.item, children: [] };
    groups.set(groupId, group);
    parentByKey.set(key, group);
  }
  for (const entry of entries) {
    const relation = entry.item?.franchise;
    if (!entry.ref || relation?.role !== 'child') continue;
    let parentKey, childKey;
    try {
      parentKey = entryRefKey(relation.parentRef);
      childKey = entryRefKey(entry.ref);
    } catch { continue; }
    if (parentKey === childKey || childOwners.has(childKey)) continue;
    const group = parentByKey.get(parentKey);
    if (!group || relation.groupId !== group.groupId) continue;
    if (entriesByRef.get(parentKey)?.length !== 1 || entriesByRef.get(childKey)?.length !== 1) continue;
    group.children.push(entry);
    childOwners.set(childKey, group.groupId);
  }
  for (const group of groups.values()) {
    group.children.sort((a, b) => {
      const order = (a.item.order ?? Number.MAX_SAFE_INTEGER) - (b.item.order ?? Number.MAX_SAFE_INTEGER);
      return order || a.ref.scope.localeCompare(b.ref.scope) || a.ref.containerId.localeCompare(b.ref.containerId) || a.ref.itemId.localeCompare(b.ref.itemId);
    });
  }
  return { groups: [...groups.values()], childOwners };
}

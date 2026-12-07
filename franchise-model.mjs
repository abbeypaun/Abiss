/* Provider- and category-independent primitives for future franchise grouping. */
import { RELEASE_OBSERVATION_TTL_MS, deriveCompletionStatus, deriveItemReleaseStatus, progressIssue } from './status-automation.mjs';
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

function observationFreshUntil(observation) {
  const hours = observation.freshnessHours;
  const duration = Number.isInteger(hours) && hours >= 1 && hours <= 168 ? hours * 3600000 : RELEASE_OBSERVATION_TTL_MS;
  return Date.parse(observation.observedAt) + duration;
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
  if (!Number.isFinite(observedAt) || !Number.isFinite(freshUntil) || freshUntil <= observedAt || observedAt > now) return fail('invalid-timestamps');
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
    value.freshnessVersion === 1 ? Infinity : Date.parse(observation.expiresAt), observationFreshUntil(observation)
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
    return { ...identity, providerType: String(metadata?.providerType || identity.providerType || item?.providerType || '').toUpperCase() };
  }).filter(identity => identity.providerType);
}

export function franchiseContinuationAnchors(parent, members = []) {
  const identities = [parent, ...members].flatMap(getProviderTypedIdentities)
    .filter(identity => identity.provider === 'anilist' && ['ANIME', 'MANGA'].includes(identity.providerType));
  const parentType = getProviderTypedIdentities(parent).find(identity => identity.provider === 'anilist')?.providerType
    || ({ anime: 'ANIME', manga: 'MANGA', 'light-novel': 'MANGA' })[parent?.mediaType?.id] || identities[0]?.providerType;
  return [...new Map(identities.filter(identity => identity.providerType === parentType)
    .map(identity => [evidenceIdentityKey(identity), identity])).values()];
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
  const freshUntil = Math.min(...reachableObservations.map(observationFreshUntil));
  if (!Number.isFinite(observedAt) || !Number.isFinite(freshUntil) || freshUntil <= observedAt || freshUntil <= now) return null;
  return {
    schemaVersion: 1,
    freshnessVersion: 1,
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

function continuationEdge(edge) {
  const { source, target, provenance } = edge || {};
  const relation = edge?.rawRelationType;
  if (edge?.policy !== 'automatic' || !source || !target || source.provider !== 'anilist' || target.provider !== 'anilist'
    || !['ANIME', 'MANGA'].includes(source.providerType) || source.providerType !== target.providerType
    || !source.providerId || !target.providerId || source.providerId === target.providerId
    || provenance?.provider !== 'anilist' || provenance.sourceId !== source.providerId || provenance.targetId !== target.providerId) return null;
  if (relation === 'SEQUEL' && edge.direction === 'target-follows-source') return [source, target];
  if (relation === 'PREQUEL' && edge.direction === 'target-precedes-source') return [target, source];
  return null;
}

function continuationFacts(graph) {
  const byKey = new Map((graph.nodes || []).map(node => [evidenceIdentityKey(node), node]));
  const facts = [];
  for (const [key, observation] of Object.entries(graph.observations || {})) {
    const node = byKey.get(key);
    if (node && !node.lifecycleExcluded && node.format !== 'MUSIC' && key === evidenceIdentityKey(observation) && Date.parse(observation.observedAt) > 0) {
      facts.push({ provider: node.provider, providerType: node.providerType, providerId: node.providerId,
        releaseStatus: observation.releaseStatus || node.releaseStatus, format: node.format, observedAt: observation.observedAt,
        freshnessHours: observation.freshnessHours ?? null });
    }
  }
  return facts;
}

function proofConnections(graph, facts) {
  const observed = new Map(facts.map(fact => [evidenceIdentityKey(fact), fact]));
  const excluded = new Set((graph.nodes || []).filter(node => node.lifecycleExcluded || node.format === 'MUSIC').map(evidenceIdentityKey));
  return (graph.edges || []).flatMap(edge => {
    const direction = continuationEdge(edge);
    const fact = observed.get(evidenceIdentityKey(edge?.source));
    if (!direction || !fact || excluded.has(evidenceIdentityKey(edge.target)) || evidenceIdentityKey(edge.sourceNode) !== evidenceIdentityKey(edge.source)
      || evidenceIdentityKey(edge.targetNode) !== evidenceIdentityKey(edge.target)) return [];
    return [{
      source: edge.source, target: edge.target, direction: edge.direction, rawRelationType: edge.rawRelationType,
      policy: edge.policy, provenance: edge.provenance, observedAt: fact.observedAt, freshnessHours: fact.freshnessHours,
      sourceReleaseStatus: edge.sourceNode.releaseStatus, targetReleaseStatus: edge.targetNode.releaseStatus
    }];
  });
}

function isPositiveRelease(status, predecessor) {
  return status === 'RELEASING' || (status === 'NOT_YET_RELEASED'
    && ['FINISHED', 'RELEASING', 'HIATUS', 'NOT_YET_RELEASED'].includes(predecessor));
}

export function validateFranchiseContinuationProof(proof, identities, now = Date.now()) {
  const fail = reason => ({ valid: false, fresh: false, reason });
  if (proof?.schemaVersion !== 1 || proof.provider !== 'anilist' || !Array.isArray(proof.steps) || proof.steps.length > 25
    || !['ANIME', 'MANGA'].includes(proof.anchor?.providerType)
    || !identities.some(identity => evidenceIdentityKey(identity) === evidenceIdentityKey(proof.anchor))) return fail('invalid-continuation-proof');
  const activeKey = evidenceIdentityKey(proof.active);
  const links = [];
  for (const step of proof.steps) {
    const direction = continuationEdge(step);
    if (!direction || step.source.providerType !== proof.anchor.providerType || !(Date.parse(step.observedAt) > 0)) return fail('invalid-continuation-path');
    links.push(direction.map(evidenceIdentityKey));
  }
  const reachable = new Set([evidenceIdentityKey(proof.anchor)]);
  for (let i = 0; i < links.length; i++) {
    for (const [from, to] of links) {
      if (reachable.has(from) || reachable.has(to)) { reachable.add(from); reachable.add(to); }
    }
  }
  if (!reachable.has(activeKey) || links.some(([from, to]) => !reachable.has(from) || !reachable.has(to))) return fail('invalid-continuation-path');
  const direct = proof.active?.releaseStatus === 'RELEASING' && proof.active.observedAt
    && proof.active.provenance === 'anilist-media' && Number.isFinite(Date.parse(proof.active.observedAt));
  const verified = proof.steps.some((step, index) => {
    const [from, to] = links[index];
    const forward = step.rawRelationType === 'SEQUEL';
    const predecessor = forward ? step.sourceReleaseStatus : step.targetReleaseStatus;
    const successor = forward ? step.targetReleaseStatus : step.sourceReleaseStatus;
    return (to === activeKey && successor === proof.active.releaseStatus && isPositiveRelease(successor, predecessor))
      || (from === activeKey && predecessor === 'RELEASING' && proof.active.releaseStatus === 'RELEASING');
  });
  const conflicts = proof.steps.some(step => (evidenceIdentityKey(step.source) === activeKey && step.sourceReleaseStatus !== proof.active.releaseStatus)
    || (evidenceIdentityKey(step.target) === activeKey && step.targetReleaseStatus !== proof.active.releaseStatus));
  const timestamps = proof.steps.map(step => Date.parse(step.observedAt));
  if (direct) timestamps.push(Date.parse(proof.active.observedAt));
  const observedAt = Math.min(...timestamps);
  const freshUntil = Math.min(...proof.steps.map(observationFreshUntil), direct ? observationFreshUntil(proof.active) : Infinity);
  if (conflicts || (!direct && !verified) || !(observedAt > 0) || timestamps.some(time => time > now)
    || Date.parse(proof.observedAt) !== observedAt) return fail('unverified-continuation');
  const invalidatedAt = proof.invalidatedAt && Date.parse(proof.invalidatedAt);
  if (proof.invalidatedAt && (!(invalidatedAt >= observedAt) || invalidatedAt > now)) return fail('invalid-continuation-proof');
  const reason = invalidatedAt ? 'conflicting-evidence' : freshUntil <= now ? 'stale-evidence' : null;
  return { valid: true, fresh: !reason, reason, refreshAfter: new Date(freshUntil).toISOString() };
}

export function buildFranchiseContinuationProof(graph, identities, now = Date.now()) {
  if (!graph?.root) return null;
  const facts = continuationFacts(graph);
  const steps = proofConnections(graph, facts);
  const blocked = new Set();
  const invalidSources = new Set((graph.issues || []).filter(issue => ['invalid-edge', 'invalid-edge-policy', 'node-identity-mismatch'].includes(issue.code)).map(issue => issue.node));
  const pairKey = (a, b) => [evidenceIdentityKey(a), evidenceIdentityKey(b)].sort().join('|');
  for (const issue of graph.issues || []) if (issue.code === 'relationship-conflict') blocked.add(pairKey(issue.source, issue.target));
  const usable = steps.filter(step => !blocked.has(pairKey(step.source, step.target)) && !invalidSources.has(evidenceIdentityKey(step.source)));
  const successors = new Map();
  for (const step of usable) {
    const [from, to] = continuationEdge(step).map(evidenceIdentityKey);
    if (!successors.has(from)) successors.set(from, new Set());
    successors.get(from).add(to);
  }
  function reaches(from, to, seen = new Set()) {
    if (from === to) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    return [...(successors.get(from) || [])].some(next => reaches(next, to, seen));
  }
  const withoutCycles = usable.filter(step => {
    const [from, to] = continuationEdge(step).map(evidenceIdentityKey);
    return !reaches(to, from);
  });
  const candidates = facts.filter(fact => fact.releaseStatus === 'RELEASING' && !invalidSources.has(evidenceIdentityKey(fact))
    && (!graph.franchiseInventory || ['TV', 'TV_SHORT'].includes(fact.format)))
    .map(fact => ({ active: { ...fact, provenance: 'anilist-media' }, step: null }));
  for (const step of withoutCycles) {
    const forward = step.rawRelationType === 'SEQUEL';
    const from = forward ? step.source : step.target;
    const to = forward ? step.target : step.source;
    const predecessor = forward ? step.sourceReleaseStatus : step.targetReleaseStatus;
    const successor = forward ? step.targetReleaseStatus : step.sourceReleaseStatus;
    if (isPositiveRelease(successor, predecessor)) candidates.push({ active: { ...to, releaseStatus: successor }, step });
    if (predecessor === 'RELEASING') candidates.push({ active: { ...from, releaseStatus: predecessor }, step });
  }
  for (const anchor of identities) {
    const anchorKey = evidenceIdentityKey(anchor);
    const paths = new Map([[anchorKey, []]]);
    const queue = [anchorKey];
    for (const key of queue) for (const step of withoutCycles) {
      const a = evidenceIdentityKey(step.source), b = evidenceIdentityKey(step.target);
      const next = a === key ? b : b === key ? a : null;
      if (next && !paths.has(next)) { paths.set(next, [...paths.get(key), step]); queue.push(next); }
    }
    for (const { active, step } of candidates) {
      const key = evidenceIdentityKey(active), path = paths.get(key);
      if (!path || invalidSources.has(key) || facts.some(fact => evidenceIdentityKey(fact) === key
        && RELEASE_STATES.has(fact.releaseStatus) && fact.releaseStatus !== active.releaseStatus)
        || usable.some(link => (evidenceIdentityKey(link.source) === key && RELEASE_STATES.has(link.sourceReleaseStatus) && link.sourceReleaseStatus !== active.releaseStatus)
          || (evidenceIdentityKey(link.target) === key && RELEASE_STATES.has(link.targetReleaseStatus) && link.targetReleaseStatus !== active.releaseStatus))) continue;
      const proofSteps = step && !path.includes(step) ? [...path, step] : path;
      const observedAt = Math.min(...proofSteps.map(edge => Date.parse(edge.observedAt)), active.observedAt ? Date.parse(active.observedAt) : Infinity);
      if (!Number.isFinite(observedAt)) continue;
      const proof = { schemaVersion: 1, provider: 'anilist', anchor, active, steps: proofSteps, observedAt: new Date(observedAt).toISOString() };
      if (validateFranchiseContinuationProof(proof, identities, now).fresh) return proof;
    }
  }
  return null;
}

export function updateFranchiseContinuationProof(current, graph, identities, now = Date.now()) {
  const next = buildFranchiseContinuationProof(graph, identities, now);
  const prior = validateFranchiseContinuationProof(current, identities, now);
  if (next && (!prior.valid || Date.parse(next.observedAt) > Date.parse(current.invalidatedAt || current.observedAt))) return next;
  if (!prior.valid || current.invalidatedAt) return null;
  const facts = continuationFacts(graph);
  const steps = proofConnections(graph, facts);
  const activeKey = evidenceIdentityKey(current.active);
  const latestConflict = [];
  const activeObservedAt = Math.max(Date.parse(current.active.observedAt) || 0, ...current.steps
    .filter(step => [evidenceIdentityKey(step.source), evidenceIdentityKey(step.target)].includes(activeKey))
    .map(step => Date.parse(step.observedAt)));
  for (const fact of facts) {
    const key = evidenceIdentityKey(fact), time = Date.parse(fact.observedAt);
    if (time <= Date.parse(current.observedAt) || time > now) continue;
    if (key === activeKey && time > activeObservedAt && RELEASE_STATES.has(fact.releaseStatus) && fact.releaseStatus !== current.active.releaseStatus) {
      latestConflict.push(time);
    }
    for (const step of current.steps) {
      if (key !== evidenceIdentityKey(step.source) || time <= Date.parse(step.observedAt)) continue;
      const updated = steps.find(edge => edge.rawRelationType === step.rawRelationType
        && evidenceIdentityKey(edge.source) === key && evidenceIdentityKey(edge.target) === evidenceIdentityKey(step.target));
      const state = updated && (key === activeKey ? updated.sourceReleaseStatus
        : evidenceIdentityKey(step.target) === activeKey ? updated.targetReleaseStatus : null);
      const conflict = graph.issues?.some(issue => issue.code === 'relationship-conflict'
        && [evidenceIdentityKey(issue.source), evidenceIdentityKey(issue.target)].includes(key)
        && [evidenceIdentityKey(issue.source), evidenceIdentityKey(issue.target)].includes(evidenceIdentityKey(step.target)));
      const forward = step.rawRelationType === 'SEQUEL';
      const wasAnnouncementEdge = current.active.releaseStatus === 'NOT_YET_RELEASED'
        && evidenceIdentityKey(forward ? step.target : step.source) === activeKey
        && isPositiveRelease(forward ? step.targetReleaseStatus : step.sourceReleaseStatus, forward ? step.sourceReleaseStatus : step.targetReleaseStatus);
      const predecessor = updated && (forward ? updated.sourceReleaseStatus : updated.targetReleaseStatus);
      const revokedAnnouncement = wasAnnouncementEdge && RELEASE_STATES.has(predecessor)
        && !isPositiveRelease(current.active.releaseStatus, predecessor);
      if ((!updated && graph.complete) || conflict || revokedAnnouncement || (RELEASE_STATES.has(state) && state !== current.active.releaseStatus)) latestConflict.push(time);
    }
  }
  return latestConflict.length ? { ...current, invalidatedAt: new Date(Math.max(...latestConflict)).toISOString() } : null;
}

function latestReleaseObservation(evidence) {
  return Math.max(...evidence.observations.map(observation => Date.parse(observation.observedAt)));
}

function latestProofObservation(proof) {
  return Math.max(Date.parse(proof.observedAt), Date.parse(proof.active?.observedAt) || 0,
    ...proof.steps.map(step => Date.parse(step.observedAt)));
}

function legacyContinuationProof(snapshot, identities, now) {
  const validation = validateFranchiseReleaseEvidence(snapshot, identities, now);
  if (!validation.valid || !snapshot.graphComplete || snapshot.provider !== 'anilist') return null;
  const nodes = new Map(validation.reachableNodes.map(node => [evidenceIdentityKey(node), node]));
  const graph = { root: snapshot.root, nodes: validation.reachableNodes, issues: [], complete: true,
    observations: Object.fromEntries(snapshot.observations.map(observation => [evidenceIdentityKey(observation), observation])),
    edges: snapshot.edges.map(edge => ({ ...edge, rawRelationType: edge.relationType,
      sourceNode: nodes.get(evidenceIdentityKey(edge.source)), targetNode: nodes.get(evidenceIdentityKey(edge.target)) })) };
  return buildFranchiseContinuationProof(graph, identities, latestReleaseObservation(snapshot));
}

function validateFranchiseTerminalEvidence(evidence, identities, now) {
  const result = validateFranchiseReleaseEvidence(evidence, identities, now);
  if (!result.valid) return result;
  const nodes = result.reachableNodes;
  if (evidence.resolutionScope !== 'continuation' || evidence.provider !== 'anilist'
    || nodes.length !== evidence.nodes.length || latestReleaseObservation(evidence) > now
    || nodes.some(node => node.provider !== 'anilist' || node.providerType !== evidence.root.providerType
      || node.releaseStatus !== 'FINISHED')
    || evidence.observations.length !== nodes.length
    || evidence.observations.some(observation => observation.releaseStatus !== 'FINISHED')
    || evidence.edges.some(edge => !continuationEdge({ ...edge, rawRelationType: edge.relationType }))) {
    return { valid: false, fresh: false, reason: 'insufficient-terminal-evidence' };
  }
  if (evidence.invalidatedAt) {
    return { ...result, fresh: false, reason: 'conflicting-evidence' };
  }
  return result;
}

function buildFranchiseTerminalEvidence(graph, identities, now) {
  if (graph.resolutionScope !== 'continuation' || !graph.complete || graph.issues?.length
    || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) return null;
  const facts = continuationFacts(graph);
  const links = proofConnections(graph, facts);
  if (links.length !== graph.edges.length
    || links.some(link => link.sourceReleaseStatus !== 'FINISHED' || link.targetReleaseStatus !== 'FINISHED')) return null;
  const snapshot = buildFranchiseReleaseEvidence(graph, { now });
  if (!snapshot) return null;
  const evidence = { ...snapshot, resolutionScope: graph.resolutionScope };
  return validateFranchiseTerminalEvidence(evidence, identities, now).fresh ? evidence : null;
}

export function updateFranchiseStatusEvidence(franchise, graph, identities, now = Date.now()) {
  const changes = {};
  if (!graph?.root) return changes;
  const priorProof = franchise?.continuationProof || (franchise?.releaseEvidence
    ? legacyContinuationProof(franchise.releaseEvidence, identities, now) : null);
  const proof = updateFranchiseContinuationProof(priorProof, graph, identities, now);
  if (proof) changes.continuationProof = proof;
  else if (priorProof && !franchise.continuationProof) changes.continuationProof = priorProof;

  const terminal = buildFranchiseTerminalEvidence(graph, identities, now);
  const previous = franchise?.terminalReleaseEvidence;
  const prior = validateFranchiseTerminalEvidence(previous, identities, now);
  if (terminal) {
    const observed = latestReleaseObservation(terminal);
    const latestProof = priorProof && !priorProof.invalidatedAt && validateFranchiseContinuationProof(priorProof, identities, now).valid
      ? latestProofObservation(priorProof) : 0;
    if (!latestProof || proof?.invalidatedAt || Date.parse(terminal.observedAt) > latestProof) {
      const mayReplace = !prior.valid || (previous.invalidatedAt
        ? observed >= Date.parse(previous.invalidatedAt) : observed > latestReleaseObservation(previous));
      if (mayReplace) changes.terminalReleaseEvidence = terminal;
      if (latestProof && !proof) changes.continuationProof = { ...priorProof, invalidatedAt: new Date(observed).toISOString() };
      return changes;
    }
  }

  if (!prior.valid || previous.invalidatedAt) return changes;
  const observations = new Map(previous.observations.map(item => [evidenceIdentityKey(item), Date.parse(item.observedAt)]));
  const linksFor = (edges, key) => new Set(edges.filter(edge => evidenceIdentityKey(edge.source) === key)
    .map(edge => [edge.relationType || edge.rawRelationType, evidenceIdentityKey(edge.target)].join('|')));
  const facts = continuationFacts(graph);
  const links = proofConnections(graph, facts);
  const conflicts = [];
  for (const fact of facts) {
    const key = evidenceIdentityKey(fact), observed = Date.parse(fact.observedAt);
    if (!observations.has(key) || observed <= observations.get(key) || observed > now) continue;
    const before = linksFor(previous.edges, key), after = linksFor(links, key);
    const conflict = graph.issues?.some(issue => issue.code === 'circular-relationship'
      || issue.code === 'relationship-conflict' && [issue.source, issue.target].some(node => evidenceIdentityKey(node) === key));
    if (conflict || (RELEASE_STATES.has(fact.releaseStatus) && fact.releaseStatus !== 'FINISHED')
      || [...after].some(link => !before.has(link))
      || (graph.complete && [...before].some(link => !after.has(link)))) conflicts.push(observed);
  }
  if (proof && !proof.invalidatedAt && Date.parse(proof.observedAt) > Date.parse(previous.observedAt)) {
    conflicts.push(Date.parse(proof.observedAt));
  }
  if (conflicts.length) changes.terminalReleaseEvidence = { ...previous, invalidatedAt: new Date(Math.max(...conflicts)).toISOString() };
  return changes;
}

export function deriveFranchiseOfficialStatus(franchise, expectedIdentities = [], now = Date.now(), identity = null) {
  const override = franchise?.officialStatusOverride;
  if (['Ongoing', 'Upcoming', 'Over', 'Unknown'].includes(override)) return { status: override, source: 'manual', fresh: true };
  const proof = validateFranchiseContinuationProof(franchise?.continuationProof, expectedIdentities, now);
  const ongoing = proof.valid && !franchise.continuationProof.invalidatedAt ? { status: 'Ongoing', source: 'provider',
    provider: 'anilist', fresh: proof.fresh, observedAt: franchise.continuationProof.observedAt,
    refreshAfter: proof.refreshAfter, reason: proof.reason } : null;
  const saved = franchise?.inventoryEvidence;
  if (saved?.provider === 'shikimori' && saved.scope === 'anime-franchise' && saved.franchiseKey === identity?.franchiseKey
    && identity?.provider === 'shikimori' && identity.mediaType === 'anime'
    && Date.parse(saved.observedAt) > 0 && Date.parse(saved.observedAt) <= now && Date.parse(saved.refreshAfter) > Date.parse(saved.observedAt)
    && saved.relevantCount > 0 && saved.memberCount >= saved.relevantCount
    && ((saved.status === 'Over' && saved.inventoryComplete === true && saved.released === saved.relevantCount)
      || (saved.status === 'Ongoing' && saved.active?.providerId && ['ongoing', 'anons'].includes(saved.active.status)))) {
    if (ongoing && (saved.status === 'Over' || Date.parse(ongoing.observedAt) > Date.parse(saved.observedAt))) return ongoing;
    if (saved.status === 'Over' && franchise.releaseEvidence && !franchise.continuationProof) {
      const legacy = snapshotSeriesStatus(franchise, expectedIdentities, now, proof);
      if (legacy.status === 'Ongoing' && !(Date.parse(franchise.terminalReleaseEvidence?.observedAt) > Date.parse(legacy.observedAt))) return legacy;
    }
    return { status: saved.status, source: 'provider', provider: saved.provider, observedAt: saved.observedAt,
      refreshAfter: saved.refreshAfter, fresh: now < Date.parse(saved.refreshAfter) };
  }
  if (ongoing) return ongoing;
  if (franchise?.terminalReleaseEvidence) {
    const terminal = validateFranchiseTerminalEvidence(franchise.terminalReleaseEvidence, expectedIdentities, now);
    if (terminal.valid && !franchise.terminalReleaseEvidence.invalidatedAt && franchise.terminalReleaseEvidence.graphComplete) {
      if (proof.valid && latestProofObservation(franchise.continuationProof) > latestReleaseObservation(franchise.terminalReleaseEvidence)) {
        return { status: 'Unknown', source: 'automatic', fresh: false, reason: proof.reason };
      }
      return { status: 'Over', source: 'provider', provider: 'anilist', fresh: terminal.fresh, reason: terminal.reason,
        observedAt: franchise.terminalReleaseEvidence.observedAt, refreshAfter: franchise.terminalReleaseEvidence.freshUntil };
    }
    return { status: 'Unknown', source: 'automatic', fresh: false, reason: terminal.reason };
  }
  return snapshotSeriesStatus(franchise, expectedIdentities, now, proof);
}

function snapshotSeriesStatus(franchise, expectedIdentities, now, proof) {
  const snapshot = franchise?.releaseEvidence;
  const validation = validateFranchiseReleaseEvidence(snapshot, expectedIdentities, now);
  const applicable = validation.valid && snapshot.graphComplete;
  if (applicable && !franchise?.continuationProof) {
    const nodes = new Map(validation.reachableNodes.map(node => [evidenceIdentityKey(node), node]));
    const relevant = new Set([evidenceIdentityKey(snapshot.root)]);
    const links = snapshot.edges.filter(edge => edge.policy === 'automatic' && ['SEQUEL', 'PREQUEL'].includes(edge.relationType)
      && edge.source.providerType === snapshot.root.providerType && edge.target.providerType === snapshot.root.providerType);
    for (let i = 0; i < links.length; i++) for (const edge of links) {
      const source = evidenceIdentityKey(edge.source), target = evidenceIdentityKey(edge.target);
      if (relevant.has(source) || relevant.has(target)) { relevant.add(source); relevant.add(target); }
    }
    const announced = links.some(edge => {
      const forward = edge.relationType === 'SEQUEL';
      const source = evidenceIdentityKey(forward ? edge.source : edge.target), target = evidenceIdentityKey(forward ? edge.target : edge.source);
      return relevant.has(source) && isPositiveRelease(nodes.get(target)?.releaseStatus, nodes.get(source)?.releaseStatus);
    });
    if (announced || [...relevant].some(key => nodes.get(key)?.releaseStatus === 'RELEASING')) return { status: 'Ongoing', source: 'provider',
      provider: 'anilist', fresh: validation.fresh, observedAt: snapshot.observedAt, refreshAfter: snapshot.freshUntil };
  }
  if (applicable && snapshot.franchiseStatus?.status === 'OVER') return { status: 'Over', source: 'provider', provider: snapshot.provider,
    fresh: validation.fresh, observedAt: snapshot.observedAt, refreshAfter: snapshot.freshUntil };
  const reason = franchise?.continuationProof ? proof.reason
    : validation.fresh ? 'franchise-terminal-state-unproven' : validation.reason;
  return { status: 'Unknown', source: 'automatic', fresh: false, reason };
}

export function deriveFranchisePersonalStatus(items = [], releaseEvidence = null, now = Date.now()) {
  const identities = items.flatMap(entry => getProviderTypedIdentities(entry?.item || entry));
  const roots = identities.filter(identity => evidenceIdentityKey(identity) === evidenceIdentityKey(releaseEvidence?.root));
  const evidence = validateFranchiseReleaseEvidence(releaseEvidence, roots, now);
  const unreleased = new Set(evidence.valid && releaseEvidence.graphComplete
    ? evidence.reachableNodes.filter(node => String(node.releaseStatus || '').toUpperCase() === 'NOT_YET_RELEASED').map(evidenceIdentityKey)
    : []);
  const seen = new Set();
  let applicable = 0;
  for (const entry of items) {
    const item = entry?.item || entry;
    if (!item || typeof item !== 'object' || Array.isArray(item)) return { status: 'In Progress' };
    if (entry?.ref) {
      let key;
      try { key = entryRefKey(entry.ref); } catch { return { status: 'In Progress' }; }
      if (seen.has(key)) return { status: 'In Progress' };
      seen.add(key);
    }
    if (progressIssue(item)) return { status: 'In Progress' };
    const itemKeys = getProviderTypedIdentities(item).map(evidenceIdentityKey);
    const release = deriveItemReleaseStatus(item, now);
    const providerUnreleased = release.provider === 'anilist' && release.raw
      ? release.raw === 'NOT_YET_RELEASED' : itemKeys.some(key => unreleased.has(key));
    if (providerUnreleased && item.current === 0) continue;
    applicable++;
    if (providerUnreleased || deriveCompletionStatus(item) !== 'Completed') return { status: 'In Progress' };
  }
  return { status: applicable ? 'Completed' : 'In Progress' };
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
    || latest.franchise.groupId !== expectedGroupId) throw new Error('The series parent changed before its metadata could be saved.');
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new TypeError('Series metadata updates must be an object.');
  const franchise = { ...latest.franchise };
  for (const [field, value] of Object.entries(fields)) {
    if (!['rating', 'officialStatusOverride', 'releaseEvidence', 'continuationProof', 'terminalReleaseEvidence', 'inventoryEvidence', 'statusRefresh', 'displayTitle', 'artwork'].includes(field)) throw new TypeError(`Unsupported series metadata field: ${field}.`);
    if (['displayTitle', 'artwork'].includes(field) && value !== null && typeof value !== 'string') {
      throw new TypeError('Series presentation fields must contain text or null.');
    }
    if (field === 'rating' && value !== null && (!Number.isInteger(value) || value < 1 || value > 10)) throw new TypeError('Series rating must be null or an integer from 1 to 10.');
    if (field === 'officialStatusOverride' && value !== null && !['Ongoing', 'Upcoming', 'Over', 'Unknown'].includes(value)) throw new TypeError('Invalid official series status override.');
    if (['releaseEvidence', 'continuationProof', 'terminalReleaseEvidence'].includes(field) && (!value || typeof value !== 'object' || Array.isArray(value))) throw new TypeError('Release evidence must be a validated object.');
    if (value === null && ['displayTitle', 'artwork'].includes(field)) delete franchise[field];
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

export function listIdentity(ref, item) {
  return ref.scope === 'library'
    ? JSON.stringify(['category', item.targetListId || item.category || 'Anime'])
    : JSON.stringify([ref.scope, ref.containerId]);
}

export function animeLookup(item) {
  const ids = getProviderIdentities(item).filter(id => id.providerType === 'ANIME');
  const mal = ids.filter(id => id.provider === 'mal'), ani = ids.filter(id => id.provider === 'anilist');
  if (mal.length > 1 || ani.length > 1 || (!mal.length && !ani.length)) return null;
  const malId = mal[0]?.providerId || null, anilistId = ani[0]?.providerId || null;
  return [malId, anilistId].every(id => !id || /^[1-9]\d{0,9}$/.test(id)) ? { malId, anilistId } : null;
}

export function animeFranchiseIdentity(item) {
  const saved = item?.shikimoriIdentity, lookup = animeLookup(item);
  const validId = id => (typeof id === 'string' || typeof id === 'number') && /^[1-9]\d{0,9}$/.test(id);
  if (!lookup || saved?.provider !== 'shikimori' || saved.mediaType !== 'anime'
    || !validId(saved.providerId) || !validId(saved.malId)
    || typeof saved.observedAt !== 'string' || !(Date.parse(saved.observedAt) > 0) || Date.parse(saved.observedAt) > Date.now() + 60_000
    || (saved.franchiseKey !== null && (typeof saved.franchiseKey !== 'string' || !/^[a-z0-9_-]{1,200}$/i.test(saved.franchiseKey)))
    || (saved.airedEpisodeCount != null && (!Number.isSafeInteger(saved.airedEpisodeCount) || saved.airedEpisodeCount <= 0))
    || (saved.anilistId != null && !validId(saved.anilistId))
    || (lookup.malId && lookup.malId !== String(saved.malId))
    || (lookup.anilistId && (!lookup.malId || saved.anilistId != null) && lookup.anilistId !== String(saved.anilistId))) return null;
  return { ...saved, providerId: String(saved.providerId), malId: String(saved.malId) };
}

export function animeFranchiseScope(items) {
  const firstType = getProviderTypedIdentities(items[0]).find(id => ['mal', 'anilist'].includes(id.provider))?.providerType;
  if (firstType === 'MANGA' || ['manga', 'light-novel'].includes(items[0]?.mediaType?.id)) return null;
  const identities = items.map(animeFranchiseIdentity).filter(id => id?.franchiseKey);
  const keys = new Set(identities.map(id => id.franchiseKey));
  return keys.size === 1 ? identities[0] : null;
}

export function inventoryStatusEvidence(inventory) {
  const { identity, members, observedAt, franchiseKey, issues } = inventory || {};
  if (inventory?.provider !== 'shikimori' || inventory.mediaType !== 'anime' || !franchiseKey
    || identity?.franchiseKey !== franchiseKey || !Array.isArray(members) || !Array.isArray(issues)
    || !(Date.parse(observedAt) > 0) || Date.parse(observedAt) > Date.now()
    || issues.includes('INVALID_RESPONSE') || !members.every(row => row.provider === 'shikimori'
      && row.mediaType === 'anime' && row.franchiseKey === franchiseKey)
    || !members.some(row => row.providerId === identity.providerId && row.malId === identity.malId)) return null;
  const relevant = members.filter(row => !['cm', 'pv', 'music'].includes(row.format));
  const ids = new Set(relevant.map(row => row.providerId));
  const linked = new Set();
  for (const row of relevant) for (const other of row.continuations || []) {
    if (other !== row.providerId && ids.has(other)) { linked.add(row.providerId); linked.add(other); }
  }
  const active = relevant.find(row => ['ongoing', 'anons'].includes(row.status)
    && (['tv', 'tv_13', 'tv_24', 'tv_48'].includes(row.format) || linked.has(row.providerId)));
  const released = relevant.filter(row => row.status === 'released').length;
  if (!active && !(inventory.inventoryComplete && !issues.length && relevant.length && released === relevant.length)) return null;
  return { provider: 'shikimori', scope: 'anime-franchise', franchiseKey, status: active ? 'Ongoing' : 'Over',
    observedAt, refreshAfter: new Date(Date.parse(observedAt) + (inventory.freshnessHours || 24) * 3600000).toISOString(),
    rootMalId: identity.malId, memberCount: members.length, relevantCount: relevant.length, released,
    inventoryComplete: inventory.inventoryComplete, active: active ? { providerId: active.providerId, status: active.status,
      format: active.format, linked: linked.has(active.providerId) } : null };
}

export function providerIdentityMatches(a, b) {
  return a.provider === b.provider && a.providerId === String(b.providerId)
    && (!a.providerType || !b.providerType || a.providerType === String(b.providerType).toUpperCase());
}

export function findDuplicateMedia(selected, items) {
  const identities = getProviderIdentities(selected);
  return items.find(item => identities.some(identity => getProviderIdentities(item)
    .some(saved => providerIdentityMatches(identity, saved))));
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
  const add = (provider, id, typeHint) => {
    const cleanProvider = String(provider || '').trim().toLowerCase();
    const cleanId = String(id ?? '').trim();
    if (!cleanProvider || !cleanId) return;
    const identity = { provider: cleanProvider, providerId: cleanId };
    if (['anilist', 'mal'].includes(cleanProvider)) {
      const mediaType = item.mediaType?.id;
      const type = typeHint || item.providerType || (mediaType === 'anime' ? 'ANIME'
        : ['manga', 'light-novel'].includes(mediaType) ? 'MANGA'
          : item.category === 'Anime' ? 'ANIME' : ['Manga', 'Light Novel'].includes(item.category) ? 'MANGA' : null);
      if (type) identity.providerType = String(type).toUpperCase();
    }
    identities.set(`${cleanProvider}:${cleanId}`, identity);
  };
  const ids = item.providerIds && typeof item.providerIds === 'object' ? item.providerIds : {};
  Object.entries(ids).forEach(([provider, id]) => add(provider, id));
  if (item.malId) add('mal', item.malId);
  if (item.provider && item.externalId) add(item.provider, item.externalId);
  for (const source of Array.isArray(item.providerMetadata) ? item.providerMetadata : []) {
    if (!source || typeof source !== 'object') continue;
    add(source.provider, source.externalId, source.providerType);
    add('mal', source.malId, source.providerType);
  }
  return [...identities.values()];
}

export function findProviderIdentityMatches(identity, containers = []) {
  const provider = String(identity?.provider || '').trim().toLowerCase();
  const providerId = String(identity?.providerId ?? '').trim();
  if (!provider || !providerId) return { status: 'invalid-identity', matches: [] };
  const matches = collectScopedEntries(containers).filter(({ item }) => getProviderIdentities(item)
    .some(candidate => providerIdentityMatches(candidate, { provider, providerId, providerType: identity.providerType })));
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
export function deriveFranchiseView(containers = [], { withinLists = false } = {}) {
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
    if (withinLists && listIdentity(entry.ref, entry.item) !== listIdentity(group.parentRef, group.parent)) continue;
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

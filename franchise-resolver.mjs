import { animeFranchiseIdentity, collectScopedEntries, entryRefKey, findProviderIdentityMatches, getProviderIdentities, resolveEntryRef, validateFranchiseHierarchy } from './franchise-model.mjs';

const DEFAULT_LIMITS = Object.freeze({ maxDepth: 4, maxNodes: 25, maxRequests: 8, concurrency: 2, timeoutMs: 12000 });

function nodeKey(node) {
  return `${String(node?.provider || '').toLowerCase()}:${String(node?.providerType || '').toUpperCase()}:${String(node?.providerId || '')}`;
}

function validNode(node) {
  return Boolean(node && node.provider && node.providerType && String(node.providerId || '').trim());
}

function edgeKey(edge) {
  return [nodeKey(edge.source), nodeKey(edge.target), edge.rawRelationType, edge.relationVersion].join('|');
}

function automaticMeaning(edge) {
  const source = nodeKey(edge.source), target = nodeKey(edge.target);
  if (edge.rawRelationType === 'SEQUEL') return `continuation:${source}>${target}`;
  if (edge.rawRelationType === 'PREQUEL') return `continuation:${target}>${source}`;
  if (edge.rawRelationType === 'PARENT') return `side-story:${target}>${source}`;
  if (edge.rawRelationType === 'ADAPTATION') return `adaptation:${source}>${target}`;
  if (edge.rawRelationType === 'SOURCE') return `adaptation:${target}>${source}`;
  return `${edge.kind}:${source}>${target}`;
}

function findAutomaticCycle(edges) {
  const adjacency = new Map();
  for (const edge of edges) {
    if (edge.policy !== 'automatic') continue;
    const source = nodeKey(edge.source), target = nodeKey(edge.target);
    let kind = edge.kind, from = source, to = target;
    if (edge.rawRelationType === 'SEQUEL') kind = 'continuation';
    else if (edge.rawRelationType === 'PREQUEL') { kind = 'continuation'; from = target; to = source; }
    else if (edge.rawRelationType === 'PARENT') { kind = 'side-story'; from = target; to = source; }
    else if (edge.rawRelationType === 'SOURCE') { kind = 'adaptation'; from = target; to = source; }
    else if (edge.rawRelationType === 'ADAPTATION') kind = 'adaptation';
    const key = `${kind}:${from}`;
    const targets = adjacency.get(key) || new Set();
    targets.add(`${kind}:${to}`);
    adjacency.set(key, targets);
  }
  const visiting = new Set(), visited = new Set();
  const visit = key => {
    if (visiting.has(key)) return true;
    if (visited.has(key)) return false;
    visiting.add(key);
    for (const target of adjacency.get(key) || []) if (visit(target)) return true;
    visiting.delete(key);
    visited.add(key);
    return false;
  };
  for (const key of adjacency.keys()) if (visit(key)) return true;
  return false;
}

export async function resolveRelationshipGraph(root, fetchNode, options = {}) {
  if (!validNode(root)) throw new TypeError('A provider, media type and provider ID are required for relationship resolution.');
  if (typeof fetchNode !== 'function') throw new TypeError('A provider relationship adapter is required.');
  const limits = { ...DEFAULT_LIMITS, ...options };
  const directOnly = options.directOnly === true;
  const pathOnly = options.pathOnly === true;
  const continuationOnly = options.continuationOnly === true;
  const pathTargets = new Set((options.pathTargets || []).filter(validNode).map(nodeKey).filter(key => key !== nodeKey(root)));
  const matchedPathTargets = new Set();
  const startedAt = Date.now();
  const nodes = new Map([[nodeKey(root), { ...root }]]);
  const paths = new Map([[nodeKey(root), []]]);
  const edges = new Map();
  const observations = new Map();
  const automaticMeanings = new Map();
  const issues = [];
  const scheduled = new Set([nodeKey(root)]);
  const automaticReachable = new Set([nodeKey(root)]);
  let queue = [{ node: root, depth: 0 }];
  let requests = 0;
  let upstreamRequests = 0, cacheHits = 0, sharedRequests = 0;
  let complete = true;
  let allPathTargetsFound = pathOnly && pathTargets.size === 0;

  while (queue.length && !allPathTargetsFound) {
    if (Date.now() - startedAt >= limits.timeoutMs) {
      complete = false;
      issues.push({ code: 'time-limit' });
      break;
    }
    const batch = queue.splice(0, Math.min(limits.concurrency, limits.maxRequests - requests));
    if (!batch.length) {
      complete = false;
      issues.push({ code: 'request-limit' });
      break;
    }
    requests += batch.length;
    let timer;
    const settled = Promise.allSettled(batch.map(({ node }) => fetchNode(node.providerType, node.providerId)));
    const results = await Promise.race([
      settled,
      new Promise(resolve => { timer = setTimeout(() => resolve(null), Math.max(1, limits.timeoutMs - (Date.now() - startedAt))); })
    ]);
    clearTimeout(timer);
    if (!results) {
      complete = false;
      issues.push({ code: 'time-limit' });
      break;
    }
    const next = [];
    for (let index = 0; index < results.length; index++) {
      const current = batch[index];
      const result = results[index];
      if (result.status === 'rejected' || result.value?.requestSource === 'upstream' || !result.value?.requestSource) upstreamRequests++;
      else if (result.value.requestSource === 'cache') cacheHits++;
      else if (result.value.requestSource === 'inflight') sharedRequests++;
      if (result.status !== 'fulfilled' || !result.value || !validNode(result.value.node)) {
        complete = false;
        const error = result.status === 'rejected' ? result.reason : null;
        issues.push({
          code: error?.code === 'RATE_LIMITED' ? 'rate-limited' : 'node-fetch-failed',
          node: nodeKey(current.node),
          status: Number.isInteger(error?.status) ? error.status : null,
          retryAfter: error?.retryAfter || null
        });
        continue;
      }
      if (nodeKey(result.value.node) !== nodeKey(current.node)) {
        complete = false;
        issues.push({ code: 'node-identity-mismatch', node: nodeKey(current.node) });
        continue;
      }
      nodes.set(nodeKey(current.node), { ...nodes.get(nodeKey(current.node)), ...result.value.node });
      if (result.value.observation && typeof result.value.observation === 'object') {
        observations.set(nodeKey(current.node), { ...result.value.observation, releaseStatus: result.value.node.releaseStatus });
      }
      if (!Array.isArray(result.value.edges)) {
        complete = false;
        issues.push({ code: 'node-fetch-failed', node: nodeKey(current.node) });
        continue;
      }
      const relations = result.value.edges;
      const ordered = continuationOnly ? [...relations].sort((a, b) => Number(b.rawRelationType === 'SEQUEL') - Number(a.rawRelationType === 'SEQUEL')) : relations;
      for (const edge of ordered) {
        if (!validNode(edge.source) || !validNode(edge.target) || nodeKey(edge.source) !== nodeKey(current.node)) {
          complete = false;
          issues.push({ code: 'invalid-edge', node: nodeKey(current.node) });
          continue;
        }
        if (!['automatic', 'confirmation', 'excluded'].includes(edge.policy)) {
          complete = false;
          issues.push({ code: 'invalid-edge-policy', node: nodeKey(current.node) });
          continue;
        }
        if ((pathOnly || continuationOnly) && (edge.policy !== 'automatic'
          || (continuationOnly && !['SEQUEL', 'PREQUEL'].includes(edge.rawRelationType))
          || String(edge.target.providerType).toUpperCase() !== String(root.providerType).toUpperCase())) continue;
        const key = edgeKey(edge);
        if (edges.has(key)) continue;
        edges.set(key, edge);
        if (edge.policy === 'automatic') {
          const pair = [nodeKey(edge.source), nodeKey(edge.target)].sort().join('|');
          const meaning = automaticMeaning(edge);
          const priorMeaning = automaticMeanings.get(pair);
          if (priorMeaning && priorMeaning !== meaning) {
            complete = false;
            issues.push({ code: 'relationship-conflict', source: edge.source, target: edge.target });
          } else automaticMeanings.set(pair, meaning);
        }
        if (edge.policy === 'excluded') continue;
        const targetKey = nodeKey(edge.target);
        const discovered = edge.targetNode || edge.target;
        if (validNode(discovered) && !observations.has(targetKey)) nodes.set(targetKey, { ...discovered });
        if (pathOnly && pathTargets.has(targetKey)) matchedPathTargets.add(targetKey);
        if (edge.policy === 'confirmation') {
          if (!paths.has(targetKey)) paths.set(targetKey, [...(paths.get(nodeKey(current.node)) || []), key]);
          continue;
        }
        if (!automaticReachable.has(targetKey)) paths.set(targetKey, [...(paths.get(nodeKey(current.node)) || []), key]);
        automaticReachable.add(targetKey);
        if (directOnly || scheduled.has(targetKey) || (pathOnly && pathTargets.has(targetKey)
          && (matchedPathTargets.size === pathTargets.size || current.depth + 1 >= limits.maxDepth))) continue;
        if (nodes.size > limits.maxNodes) {
          complete = false;
          issues.push({ code: 'node-limit' });
          continue;
        }
        if (current.depth + 1 > limits.maxDepth) {
          complete = false;
          issues.push({ code: 'depth-limit' });
          continue;
        }
        scheduled.add(targetKey);
        next.push({ node: discovered, depth: current.depth + 1 });
      }
    }
    queue.push(...next);
    if (pathOnly && pathTargets.size > 0 && matchedPathTargets.size === pathTargets.size) {
      allPathTargetsFound = true;
      queue = [];
    }
  }

  if (queue.length) {
    complete = false;
    if (!issues.some(issue => issue.code === 'request-limit')) issues.push({ code: 'request-limit' });
  }
  if (findAutomaticCycle([...edges.values()])) {
    complete = false;
    issues.push({ code: 'circular-relationship' });
  }
  const pathIntegrityFailure = issues.some(issue => [
    'invalid-edge', 'invalid-edge-policy', 'node-identity-mismatch', 'relationship-conflict', 'circular-relationship'
  ].includes(issue.code));
  const pathSearchComplete = pathOnly && !pathIntegrityFailure && (complete || allPathTargetsFound);
  return {
    graphVersion: 1,
    resolutionScope: directOnly ? 'direct' : pathOnly ? 'paths' : continuationOnly ? 'continuation' : 'franchise',
    root: { ...root },
    nodes: [...nodes.values()],
    edges: [...edges.values()],
    observations: Object.fromEntries(observations),
    paths: Object.fromEntries(paths),
    complete: pathOnly ? false : complete,
    ...(pathOnly ? { pathSearch: {
      complete: pathSearchComplete,
      targetCount: pathTargets.size,
      matchedTargets: [...matchedPathTargets],
      limits: { maxDepth: limits.maxDepth, maxNodes: limits.maxNodes, maxRequests: limits.maxRequests, timeoutMs: limits.timeoutMs, requests, upstreamRequests, cacheHits, sharedRequests, elapsedMs: Date.now() - startedAt },
      issues
    } } : {}),
    limits: { ...limits, requests, upstreamRequests, cacheHits, sharedRequests, elapsedMs: Date.now() - startedAt },
    issues
  };
}

function resolveMatchedEntry(entry, containers, hierarchy) {
  const franchise = entry.item.franchise;
  const key = entryRefKey(entry.ref);
  const relevantIssues = hierarchy.issues.filter(issue => issue.key === key || issue.parentKey === key
    || (franchise?.groupId && issue.groupId === franchise.groupId) || issue.keys?.includes(key));
  if (relevantIssues.length) return { status: 'invalid-hierarchy', ref: entry.ref, issues: relevantIssues };
  if (!franchise) return { status: 'found', ref: entry.ref, entry: entry.item };
  if (franchise.role === 'parent' && franchise.groupId) return { status: 'found', ref: entry.ref, entry: entry.item };
  if (franchise.role !== 'child' || !franchise.groupId) return { status: 'invalid-hierarchy', ref: entry.ref };
  const parentResult = resolveEntryRef(containers, franchise.parentRef);
  if (parentResult.status !== 'found') return { status: parentResult.status === 'ambiguous' ? 'ambiguous' : 'invalid-hierarchy', ref: entry.ref };
  const parent = parentResult.matches[0];
  if (parent.item.franchise?.role !== 'parent' || parent.item.franchise.groupId !== franchise.groupId) {
    return { status: 'invalid-hierarchy', ref: entry.ref };
  }
  const catalog = item => item.providerType || getProviderIdentities(item).find(id => id.providerType)?.providerType
    || ({ anime: 'ANIME', manga: 'MANGA', 'light-novel': 'MANGA' })[item.mediaType?.id];
  const parentType = catalog(parent.item), memberType = catalog(entry.item);
  if (parentType && memberType && parentType !== memberType) return { status: 'invalid-hierarchy', ref: entry.ref };
  return { status: 'found', ref: parent.ref, entry: parent.item };
}

export function matchRelationshipCandidates(graph, containers = [], { storageReady = true, eligible = () => true } = {}) {
  if (!graph || !validNode(graph.root)) return { status: 'invalid-graph', candidates: [], confirmationCandidates: [], issues: [{ code: 'invalid-root' }] };
  const hierarchy = validateFranchiseHierarchy(containers);
  const rootKey = nodeKey(graph.root);
  const candidates = new Map();
  const confirmationCandidates = new Map();
  const issues = [...(graph.issues || [])];
  const confirmationEdges = (graph.edges || []).filter(edge => edge.policy === 'confirmation');

  const collect = (nodes, destination, policy) => {
    for (const node of nodes) {
      if (!validNode(node) || nodeKey(node) === rootKey) continue;
      const identities = [{ provider: node.provider, providerId: node.providerId, providerType: node.providerType }];
      if (node.malId) identities.push({ provider: 'mal', providerId: node.malId, providerType: node.providerType });
      for (const identity of identities) {
        const matches = findProviderIdentityMatches(identity, containers);
        const eligibleMatches = matches.matches.filter(entry => !entry.ref || eligible(entry));
        if (eligibleMatches.length === 0) continue;
        if (eligibleMatches.length > 1) {
          issues.push({ code: 'duplicate-provider-identity', identity });
          continue;
        }
        const matched = eligibleMatches[0];
        if (!matched.ref) {
          issues.push({ code: 'invalid-scoped-reference', identity });
          continue;
        }
        if (policy === 'automatic' && node.provider === 'anilist' && node.malId
          && getProviderIdentities(matched.item).some(id => id.providerType === node.providerType
            && ((id.provider === 'anilist' && id.providerId !== String(node.providerId))
              || (id.provider === 'mal' && id.providerId !== String(node.malId))))) {
          issues.push({ code: 'relationship-conflict', ref: matched.ref });
          continue;
        }
        const resolved = resolveMatchedEntry(matched, containers, hierarchy);
        if (resolved.status !== 'found') {
          issues.push({ code: resolved.status === 'ambiguous' ? 'ambiguous-parent-reference' : 'invalid-parent-reference', ref: matched.ref });
          continue;
        }
        if (!eligible({ ref: resolved.ref, item: resolved.entry })) continue;
        let key;
        try { key = entryRefKey(resolved.ref); } catch {
          issues.push({ code: 'invalid-candidate-reference' });
          continue;
        }
        const candidate = destination.get(key) || {
          ref: resolved.ref,
          title: resolved.entry.title || '',
          evidence: [],
          matchedRefs: []
        };
        const matchedRefKey = entryRefKey(matched.ref);
        if (!candidate.matchedRefs.some(ref => entryRefKey(ref) === matchedRefKey)) candidate.matchedRefs.push(matched.ref);
        candidate.evidence.push({
          identity,
          matchedRef: matched.ref,
          resolvedParent: resolved.ref,
          policy,
          relationshipPath: (graph.paths?.[nodeKey(node)] || []).map(edgeId => (graph.edges || []).find(edge => edgeKey(edge) === edgeId)).filter(Boolean)
        });
        destination.set(key, candidate);
      }
    }
  };

  const autoNodes = (graph.nodes || []).filter(node => nodeKey(node) !== rootKey && node.providerType === graph.root.providerType
    && (graph.edges || []).some(edge => edge.policy === 'automatic' && nodeKey(edge.target) === nodeKey(node)));
  collect(autoNodes, candidates, 'automatic');
  const confirmationNodes = confirmationEdges.map(edge => edge.targetNode || edge.target).filter(Boolean);
  collect(confirmationNodes, confirmationCandidates, 'confirmation');

  const distinct = [...candidates.values()];
  const duplicateIssue = issues.some(issue => ['duplicate-provider-identity', 'invalid-scoped-reference', 'invalid-parent-reference', 'ambiguous-parent-reference', 'relationship-conflict'].includes(issue.code));
  const resolutionComplete = graph.pathSearch ? graph.pathSearch.complete : graph.complete;
  const status = !resolutionComplete ? 'incomplete'
    : duplicateIssue ? 'ambiguous'
      : distinct.length > 1 ? 'ambiguous'
        : distinct.length === 1 ? 'candidate' : 'none';
  if (!storageReady) {
    return {
      status: 'incomplete', candidates: [], confirmationCandidates: [],
      issues: [...issues, { code: 'storage-not-ready' }], complete: false, confidence: 'uncertain'
    };
  }
  return {
    status,
    candidates: distinct,
    confirmationCandidates: [...confirmationCandidates.values()],
    issues,
    complete: Boolean(resolutionComplete),
    confidence: resolutionComplete && status === 'candidate' ? 'provider-verified' : 'uncertain'
  };
}

export { DEFAULT_LIMITS };

export function matchAnimeFranchise(selected, containers, eligible) {
  const identity = animeFranchiseIdentity(selected);
  if (!identity?.franchiseKey) return null;
  const entries = collectScopedEntries(containers).filter(entry => entry.ref && eligible(entry));
  const hierarchy = validateFranchiseHierarchy(containers), byAnchor = new Map(), issues = [];
  const keys = new Map(), seen = new Map();
  for (const entry of entries) {
    const saved = animeFranchiseIdentity(entry.item);
    const matchesKey = saved?.franchiseKey === identity.franchiseKey;
    const ids = getProviderIdentities(entry.item).filter(id => id.providerType === 'ANIME');
    for (const id of ids) {
      const key = nodeKey(id);
      if (seen.has(key) && (matchesKey || seen.get(key))) issues.push({ code: 'duplicate-provider-identity', identity: id });
      seen.set(key, matchesKey || seen.get(key) || false);
    }
    if (!saved?.franchiseKey) continue;
    const resolved = resolveMatchedEntry(entry, containers, hierarchy);
    if (resolved.status !== 'found' || !eligible({ ref: resolved.ref, item: resolved.entry })) {
      if (saved?.franchiseKey === identity.franchiseKey) issues.push({ code: 'invalid-parent-reference' });
      continue;
    }
    const anchor = entryRefKey(resolved.ref);
    if (!keys.has(anchor)) keys.set(anchor, new Set());
    keys.get(anchor).add(saved.franchiseKey);
    if (saved.franchiseKey !== identity.franchiseKey) continue;
    const candidate = byAnchor.get(anchor) || { ref: resolved.ref, title: resolved.entry.title,
      matchedRefs: [], evidence: [], membership: { kind: 'franchise-membership', confidence: 'provider-verified',
        franchiseKey: identity.franchiseKey, evidence: [] } };
    const source = ids.find(id => id.provider === 'mal' ? id.providerId === saved.malId : id.provider === 'anilist');
    candidate.matchedRefs.push(entry.ref);
    candidate.evidence.push({ matchedRef: entry.ref, identity: source });
    candidate.membership.evidence.push({ provider: 'shikimori', mediaType: 'anime', sourceId: identity.providerId,
      targetId: saved.providerId, relationType: 'SHARED_FRANCHISE', observedAt: saved.observedAt });
    byAnchor.set(anchor, candidate);
  }
  for (const key of byAnchor.keys()) if (keys.get(key).size > 1) issues.push({ code: 'relationship-conflict' });
  const candidates = [...byAnchor.values()];
  return { method: 'Shikimori', candidates, confirmationCandidates: [], issues,
    complete: !issues.length, verifiedChoices: !issues.length,
    status: issues.length ? 'incomplete'
      : candidates.length > 1 ? 'ambiguous' : candidates.length ? 'candidate' : 'none' };
}

export function reconcileAnimeMatches(selected, primary, relationships, containers) {
  const candidates = new Map(relationships.candidates.map(candidate => [entryRefKey(candidate.ref), candidate]));
  for (const candidate of primary?.candidates || []) candidates.set(entryRefKey(candidate.ref), candidate);
  const issues = [...(primary?.issues || []), ...relationships.issues];
  const selectedKey = animeFranchiseIdentity(selected)?.franchiseKey;
  const groups = new Map();
  const entries = relationships.candidates.length ? collectScopedEntries(containers) : [];
  for (const { ref, item } of entries) {
    const key = animeFranchiseIdentity(item)?.franchiseKey;
    if (!key || !ref) continue;
    const anchor = item.franchise?.role === 'child' ? item.franchise.parentRef : ref;
    let id;
    try { id = entryRefKey(anchor); } catch { continue; }
    if (!candidates.has(id)) continue;
    if (!groups.has(id)) groups.set(id, new Set(selectedKey ? [selectedKey] : []));
    groups.get(id).add(key);
  }
  if ([...groups.values()].some(keys => keys.size > 1)) issues.push({ code: 'relationship-conflict' });
  if (issues.some(issue => GROUPING_INTEGRITY_ISSUES.has(issue.code))) {
    return { ...relationships, status: 'incomplete', candidates: [...candidates.values()], issues, complete: false, verifiedChoices: false };
  }
  if (!primary?.candidates.length) return relationships;
  return { ...primary, candidates: [...candidates.values()], issues, status: candidates.size > 1 ? 'ambiguous' : 'candidate' };
}

export const GROUPING_INTEGRITY_ISSUES = new Set([
  'duplicate-provider-identity', 'invalid-scoped-reference', 'invalid-parent-reference',
  'ambiguous-parent-reference', 'invalid-candidate-reference', 'invalid-root', 'invalid-edge',
  'invalid-edge-policy', 'node-identity-mismatch', 'relationship-conflict', 'circular-relationship'
]);

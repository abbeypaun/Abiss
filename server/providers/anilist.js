// AniList GraphQL: primary provider for anime. No API key required.
const { request, ProviderError } = require('../http');

const QUERY_FIELDS = `
  Page(page: 1, perPage: 8) {
    media(__FILTERS__, sort: SEARCH_MATCH) {
      id idMal type siteUrl
      title { romaji english native }
      coverImage { extraLarge large }
      description(asHtml: false)
      episodes chapters volumes duration status seasonYear season format averageScore genres
      startDate { year month day } endDate { year month day }
      nextAiringEpisode { episode airingAt }
      relations { edges { relationType node { type status } } }
      studios(isMain: true) { nodes { name } }
    }
  }
`;

function buildSearchQuery({ format, excludeNovel }) {
  const declarations = ['$search: String', '$type: MediaType!'];
  const filters = ['search: $search', 'type: $type'];
  if (format) { declarations.push('$format: MediaFormat'); filters.push('format: $format'); }
  if (excludeNovel) { declarations.push('$formatNot: MediaFormat'); filters.push('format_not: $formatNot'); }
  return `query (${declarations.join(', ')}) {\n${QUERY_FIELDS.replace('__FILTERS__', filters.join(', '))}\n}`;
}

const RELATIONSHIPS_QUERY = `
query ($id: Int) {
  Media(id: $id) {
    id idMal type format status
    relations {
      edges {
        relationType(version: 3)
        node { id idMal type format status }
      }
    }
  }
}`;

function normalizedMediaType(type, format) {
  if (type === 'ANIME') return { id: 'anime', label: 'Anime' };
  if (type === 'MANGA' && format === 'NOVEL') return { id: 'light-novel', label: 'Light Novel' };
  if (type === 'MANGA') return { id: 'manga', label: 'Manga' };
  return { id: 'unspecified', label: 'Unspecified' };
}

function normalizeRelationshipEdge(source, edge) {
  const target = edge?.node;
  const rawRelationType = String(edge?.relationType || '');
  const targetType = String(target?.type || '');
  const sameType = ['ANIME', 'MANGA'].includes(source.type) && source.type === targetType
    && normalizedMediaType(source.type, source.format).id === normalizedMediaType(targetType, target?.format).id;
  const rules = {
    SEQUEL: { kind: 'sequel', direction: 'target-follows-source', policy: sameType ? 'automatic' : 'excluded' },
    PREQUEL: { kind: 'prequel', direction: 'target-precedes-source', policy: sameType ? 'automatic' : 'excluded' },
    ADAPTATION: { kind: 'adaptation', direction: 'target-adapts-source', policy: 'confirmation' },
    SOURCE: { kind: 'source', direction: 'target-is-source-of-source', policy: 'confirmation' },
    PARENT: { kind: 'parent', direction: 'target-is-parent-of-source', policy: sameType ? 'automatic' : 'excluded' },
    SIDE_STORY: { kind: 'side-story', direction: 'target-is-side-story-of-source', policy: sameType ? 'automatic' : 'excluded' },
    SPIN_OFF: { kind: 'spin-off', direction: 'target-spins-off-source', policy: 'confirmation' },
    ALTERNATIVE: { kind: 'alternative', direction: 'target-is-alternative-to-source', policy: 'confirmation' },
    SUMMARY: { kind: 'summary', direction: 'target-summarizes-source', policy: sameType ? 'automatic' : 'excluded' },
    COMPILATION: { kind: 'compilation', direction: 'target-compiles-source', policy: sameType ? 'automatic' : 'excluded' },
    CONTAINS: { kind: 'contains', direction: 'source-contains-target', policy: 'confirmation' },
    CHARACTER: { kind: 'character', direction: 'shared-character', policy: 'excluded' },
    SAME_UNIVERSE: { kind: 'same-universe', direction: 'same-universe', policy: 'excluded' },
    OTHER: { kind: 'other', direction: 'unspecified', policy: 'excluded' }
  };
  const rule = rules[rawRelationType] || { kind: 'unknown', direction: 'unknown', policy: 'excluded' };
  return {
    source: { provider: 'anilist', providerType: source.type, providerId: String(source.id) },
    target: target?.id ? { provider: 'anilist', providerType: targetType, providerId: String(target.id) } : null,
    kind: rule.kind,
    rawRelationType,
    relationVersion: 3,
    direction: rule.direction,
    policy: rule.policy,
    sourceNode: normalizeNode(source),
    targetNode: target?.id ? normalizeNode(target) : null,
    provenance: { provider: 'anilist', sourceId: String(source.id), targetId: target?.id ? String(target.id) : null }
  };
}

function normalizeNode(media) {
  return {
    provider: 'anilist',
    providerId: String(media.id),
    malId: media.idMal ? String(media.idMal) : null,
    providerType: String(media.type || ''),
    mediaType: normalizedMediaType(media.type, media.format),
    format: media.format || null,
    releaseStatus: media.status || 'UNKNOWN'
  };
}

async function postGraphQL(query, variables, timeoutMs) {
  const json = await request('AniList', 'https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables })
  }, timeoutMs);
  if (Array.isArray(json?.errors) && json.errors.length) {
    throw new ProviderError('AniList', 'AniList returned a GraphQL error.', 502, 'UPSTREAM_GRAPHQL_ERROR');
  }
  return json;
}

function stripHtml(text) {
  return (text || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

async function search(query, { type = 'ANIME', format = null, excludeNovel = false, timeoutMs = 4500 } = {}) {
  if (!['ANIME', 'MANGA'].includes(type) || (format !== null && format !== 'NOVEL') || (format === 'NOVEL' && type !== 'MANGA')) {
    throw new ProviderError('AniList', 'Unsupported AniList search type.', 400, 'BAD_QUERY');
  }
  const variables = { search: query, type };
  if (format) variables.format = format;
  if (excludeNovel) variables.formatNot = 'NOVEL';
  const json = await postGraphQL(buildSearchQuery({ format, excludeNovel }), variables, timeoutMs);
  const list = json?.data?.Page?.media || [];
  return list.map(m => {
    const hasUpcomingContinuation = type === 'ANIME' && (m.relations?.edges || []).some(edge => (
      edge.relationType === 'SEQUEL'
      && edge.node?.type === 'ANIME'
      && ['NOT_YET_RELEASED', 'RELEASING'].includes(edge.node.status)
    ));
    const typeInfo = normalizedMediaType(m.type || type, m.format);
    const usesChapters = type === 'MANGA' && Number.isSafeInteger(m.chapters) && m.chapters > 0;
    const usesVolumes = type === 'MANGA' && !usesChapters && Number.isSafeInteger(m.volumes) && m.volumes > 0;
    const progressUnit = type === 'ANIME'
      ? { id: 'episodes', label: 'ep' }
      : usesChapters ? { id: 'chapters', label: 'ch' }
        : usesVolumes ? { id: 'volumes', label: 'vol' } : { id: 'unspecified', label: '' };
    return {
      provider: 'AniList',
      externalId: String(m.id),
      malId: m.idMal ? String(m.idMal) : null,
      category: typeInfo.label,
      title: m.title.english || m.title.romaji || m.title.native || 'Untitled',
      originalTitle: m.title.native || '',
      romajiTitle: m.title.romaji || '',
      englishTitle: m.title.english || '',
      description: stripHtml(m.description),
      total: type === 'ANIME' ? (Number.isSafeInteger(m.episodes) && m.episodes > 0 ? m.episodes : null)
        : usesChapters ? m.chapters : usesVolumes ? m.volumes : null,
      chapterCount: Number.isSafeInteger(m.chapters) && m.chapters > 0 ? m.chapters : null,
      volumeCount: Number.isSafeInteger(m.volumes) && m.volumes > 0 ? m.volumes : null,
      epLength: Number.isSafeInteger(m.duration) && m.duration > 0 ? m.duration : null,
      seriesStatus: m.status === 'FINISHED' ? 'finished' : m.status === 'NOT_YET_RELEASED' ? 'not-yet-released' : 'ongoing',
      image: m.coverImage?.extraLarge || m.coverImage?.large || '',
      tags: m.genres || [],
      year: m.seasonYear || m.startDate?.year || '',
      season: m.season ? m.season.toLowerCase() : null,
      format: m.format || null,
      providerType: m.type || 'ANIME',
      mediaType: normalizedMediaType(m.type || 'ANIME', m.format),
      progressUnit,
      releaseStatus: m.status || 'UNKNOWN',
      airingStatus: m.status || null,
      releaseObservedAt: new Date().toISOString(),
      hasUpcomingContinuation,
      startDate: m.startDate ? [m.startDate.year, m.startDate.month, m.startDate.day].filter(Boolean).join('-') : '',
      endDate: m.endDate ? [m.endDate.year, m.endDate.month, m.endDate.day].filter(Boolean).join('-') : '',
      nextEpisode: m.nextAiringEpisode?.episode || null,
      subtitle: [m.format, m.season ? m.season.toLowerCase() : '', m.studios?.nodes?.[0]?.name].filter(Boolean).join(' · '),
      score: m.averageScore ? Math.round(m.averageScore / 10 * 10) / 10 : null,
      url: m.siteUrl || ''
    };
  });
}

async function getRelationships(providerType, id, { timeoutMs = 4000 } = {}) {
  if (!['ANIME', 'MANGA'].includes(providerType)) throw new ProviderError('AniList', 'Unsupported AniList media type.', 400, 'BAD_QUERY');
  const mediaId = Number(id);
  if (!Number.isSafeInteger(mediaId) || mediaId < 1) throw new ProviderError('AniList', 'A valid AniList item ID is required.', 400, 'BAD_QUERY');
  const json = await postGraphQL(RELATIONSHIPS_QUERY, { id: mediaId }, timeoutMs);
  const media = json?.data?.Media;
  if (!media || !media.id || !media.type) throw new ProviderError('AniList', 'AniList returned no media for this ID.', 404, 'NOT_FOUND');
  const source = normalizeNode(media);
  const edges = Array.isArray(media.relations?.edges)
    ? media.relations.edges.map(edge => normalizeRelationshipEdge(media, edge)) : null;
  return { node: source, edges };
}

async function animeMalMappings(ids) {
  const json = await postGraphQL(`query ($ids: [Int!]!) {
    Page(page: 1, perPage: 25) { media(id_in: $ids, type: ANIME) { id idMal type } }
  }`, { ids: ids.map(Number) }, 4000);
  const rows = json?.data?.Page?.media;
  if (!Array.isArray(rows) || rows.some(row => row?.type !== 'ANIME' || !ids.includes(String(row.id)))
    || new Set(rows.map(row => row.id)).size !== rows.length) throw new ProviderError('AniList', 'Invalid anime identity mapping.');
  return rows.filter(row => Number.isSafeInteger(row.idMal) && row.idMal > 0)
    .map(row => ({ anilistId: String(row.id), malId: String(row.idMal) }));
}

module.exports = { search, getRelationships, animeMalMappings, normalizeRelationshipEdge, normalizeNode, normalizedMediaType };

const PROGRESS_STATES = new Set(['idle', 'in_progress', 'completed']);
const TRANSIENT_STATUSES = new Set(['in progress', 'completed']);

function isTransientStatus(value) {
    return TRANSIENT_STATUSES.has(String(value ?? '').trim().toLowerCase());
}

export function normalizeAiringStatus(value) {
    const status = String(value ?? '').trim().toLowerCase().replace(/[_-]+/g, ' ');
    if (!status) return null;
    if (status === 'upcoming' || status === 'not yet released' || status === 'unreleased') return 'upcoming';
    if (status === 'unknown') return 'unknown';
    if (/finished|ended|cancelled|canceled|over|complete/.test(status)) return 'over';
    if (/returning|ongoing|releasing|airing|running|in production|not yet released|planned|in development|active/.test(status)) {
        return 'ongoing';
    }
    return null;
}

export function effectiveSeriesStatus(value) {
    const status = normalizeAiringStatus(value);
    if (status === 'ongoing' || status === 'upcoming') return 'Ongoing';
    return status === 'over' ? 'Over' : 'Unknown';
}

export const RELEASE_OBSERVATION_TTL_MS = 24 * 60 * 60 * 1000;

const ITEM_RELEASE_STATES = {
    anilist: { FINISHED: 'Over', RELEASING: 'Ongoing', NOT_YET_RELEASED: 'Ongoing', HIATUS: 'Ongoing', CANCELLED: 'Over' },
    tmdb: { ENDED: 'Over', CANCELED: 'Over', 'RETURNING SERIES': 'Ongoing', PLANNED: 'Ongoing', 'IN PRODUCTION': 'Ongoing', PILOT: 'Ongoing' },
    tvmaze: { ENDED: 'Over', RUNNING: 'Ongoing', 'IN DEVELOPMENT': 'Ongoing', 'TO BE DETERMINED': 'Unknown' }
};

export function deriveItemReleaseStatus(item, now = Date.now()) {
    const sources = Array.isArray(item?.providerMetadata) ? item.providerMetadata : [];
    const primary = String(item?.provider || '').toLowerCase();
    const matching = sources.filter(source => !primary || String(source?.provider || '').toLowerCase() === primary)
        .filter(source => !item?.externalId || !source.externalId || String(source.externalId) === String(item.externalId));
    const provider = primary || String(matching[0]?.provider || '').toLowerCase();
    const states = Object.hasOwn(ITEM_RELEASE_STATES, provider) ? ITEM_RELEASE_STATES[provider] : null;
    const metadata = matching.find(source => source?.releaseStatus && source.releaseStatus !== 'UNKNOWN');
    const stored = [item, metadata].filter(source => source?.releaseStatus && source.releaseStatus !== 'UNKNOWN')
        .sort((a, b) => (Date.parse(b.releaseObservedAt) || 0) - (Date.parse(a.releaseObservedAt) || 0))[0];
    const raw = typeof stored?.releaseStatus === 'string' ? stored.releaseStatus.trim().toUpperCase() : null;
    if (states && raw && Object.hasOwn(states, raw)) {
        const observedAt = Date.parse(stored.releaseObservedAt || '');
        const stale = Boolean(stored.releaseObservedAt)
            && (!Number.isFinite(observedAt) || observedAt > now || now - observedAt >= RELEASE_OBSERVATION_TTL_MS);
        return { status: stale ? 'Unknown' : states[raw], raw, provider, stale, reason: stale ? 'stale-evidence' : states[raw] === 'Unknown' ? 'unknown-release-state' : null };
    }
    const legacy = matching.find(source => source?.airingStatus);
    const contaminated = provider !== 'tvmaze' && Boolean(item?.hasUpcomingContinuation || legacy?.hasUpcomingContinuation);
    const normalized = legacy?.airingStatus || item?.autoAiringStatus;
    if (states && !raw && normalized && !contaminated) {
        const state = String(normalized).trim().toUpperCase();
        const ambiguousLegacy = (provider === 'tmdb' && state === 'RETURNING SERIES')
            || (provider === 'anilist' && state === 'RELEASING' && item?.hasUpcomingContinuation !== false);
        if (!ambiguousLegacy && Object.hasOwn(states, state)) return { status: states[state], raw: state, provider, stale: false };
        if (provider === 'anilist' && item?.externalId && normalized === 'upcoming') {
            return { status: 'Ongoing', raw: 'NOT_YET_RELEASED', provider, stale: false };
        }
        if (provider === 'tvmaze' && ['ongoing', 'over'].includes(normalized)) {
            return { status: effectiveSeriesStatus(normalized), raw: null, provider, stale: false };
        }
    }
    return { status: 'Unknown', raw, provider, stale: false, reason: states ? 'unknown-release-state' : 'unsupported-provider' };
}

export function progressIssue({ current, total }) {
    if (!Number.isFinite(current) || current < 0) return 'Enter a progress value of 0 or more.';
    if (total == null) return null;
    if (!Number.isFinite(total) || total < 0) return 'Total must be a number of 0 or more.';
    return current > total ? `Progress cannot exceed the total of ${total}.` : null;
}

function completionOverride(item) {
    const overrides = item.statusAutomation?.overrides;
    if (overrides?.seriesStatus) {
        if (item.seriesStatus === 'finished') return 'Completed';
        if (item.seriesStatus === 'not_finished') return 'In Progress';
    }
    if (overrides?.status || overrides?.seriesStatus) {
        return ['Completed', 'In Progress'].includes(item.status) ? item.status : null;
    }
    return null;
}

export function deriveCompletionStatus(item) {
    if (progressIssue(item)) return 'In Progress';
    if (item.total != null) return item.current === item.total ? 'Completed' : 'In Progress';
    const explicit = completionOverride(item);
    if (explicit) return explicit;
    const legacy = String(item.completionStatus || item.status || '').toLowerCase();
    return item.statusAutomation?.progressState !== 'completed' && ['completed', 'complete', 'finished'].includes(legacy)
        ? 'Completed' : 'In Progress';
}

export function normalizeStatusAutomation(item) {
    const saved = item.statusAutomation && typeof item.statusAutomation === 'object'
        ? item.statusAutomation
        : {};
    const overrides = saved.overrides && typeof saved.overrides === 'object'
        ? saved.overrides
        : {};
    const progressState = PROGRESS_STATES.has(saved.progressState) ? saved.progressState : 'idle';
    item.statusAutomation = {
        ...saved,
        overrides: {
            status: Boolean(overrides.status),
            seriesStatus: Boolean(overrides.seriesStatus),
            airingStatus: Boolean(overrides.airingStatus)
        },
        previousStatus: typeof saved.previousStatus === 'string' ? saved.previousStatus : null,
        progressState
    };
    return item.statusAutomation;
}

export function applyProgressStatus(item) {
    const automation = normalizeStatusAutomation(item);
    const current = Number(item.current);
    const progressState = item.total != null && !progressIssue({ current, total: item.total }) && current === item.total
        ? 'completed'
        : (Number.isFinite(current) && current > 0 ? 'in_progress' : 'idle');

    if (!automation.overrides.status) {
        if (progressState === 'idle') {
            if (automation.progressState !== 'idle' || isTransientStatus(item.status)) {
                item.status = automation.previousStatus && !isTransientStatus(automation.previousStatus)
                    ? automation.previousStatus
                    : 'Plan to Watch/Read';
            }
            automation.previousStatus = null;
        } else {
            if (automation.progressState === 'idle' && !automation.previousStatus) {
                automation.previousStatus = isTransientStatus(item.status) ? null : item.status || null;
            }
            item.status = progressState === 'completed' ? 'Completed' : 'In Progress';
        }
    } else if (progressState === 'idle') {
        automation.previousStatus = null;
    }

    if (!automation.overrides.seriesStatus) {
        item.seriesStatus = progressState === 'completed' ? 'finished' : 'not_finished';
    }
    automation.progressState = progressState;
    return item;
}

export function applyAiringMetadata(item, value) {
    const status = normalizeAiringStatus(value);
    if (!status) return null;

    item.autoAiringStatus = status;
    const automation = normalizeStatusAutomation(item);
    if (!automation.overrides.airingStatus) item.airingStatus = status;
    return status;
}

export function clearStatusOverrides(item) {
    const automation = normalizeStatusAutomation(item);
    automation.overrides.status = false;
    automation.overrides.seriesStatus = false;
    automation.overrides.airingStatus = false;

    if (Number(item.current) <= 0 && isTransientStatus(item.status)
        && automation.previousStatus && !isTransientStatus(automation.previousStatus)) {
        item.status = automation.previousStatus;
    }
    automation.progressState = 'idle';
    applyProgressStatus(item);

    const automaticAiringStatus = normalizeAiringStatus(item.autoAiringStatus);
    if (automaticAiringStatus) item.airingStatus = automaticAiringStatus;
    return item;
}

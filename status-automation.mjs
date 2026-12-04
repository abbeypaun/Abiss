const PROGRESS_STATES = new Set(['idle', 'in_progress', 'completed']);
const TRANSIENT_STATUSES = new Set(['in progress', 'completed']);

function isTransientStatus(value) {
    return TRANSIENT_STATUSES.has(String(value ?? '').trim().toLowerCase());
}

export function normalizeAiringStatus(value, hasUpcomingContinuation = false) {
    if (hasUpcomingContinuation) return 'ongoing';
    const status = String(value ?? '').trim().toLowerCase().replace(/[_-]+/g, ' ');
    if (!status) return null;
    if (/finished|ended|cancelled|canceled|over|complete/.test(status)) return 'over';
    if (/returning|ongoing|releasing|airing|running|in production|not yet released|planned|in development|active/.test(status)) {
        return 'ongoing';
    }
    return null;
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
    const total = Number(item.total);
    const progressState = Number.isFinite(current) && current > 0
        ? Number.isFinite(total) && total > 0 && current >= total ? 'completed' : 'in_progress'
        : 'idle';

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

export function applyAiringMetadata(item, value, hasUpcomingContinuation = false) {
    const status = normalizeAiringStatus(value, hasUpcomingContinuation);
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

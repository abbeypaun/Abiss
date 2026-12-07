const assert = require('node:assert/strict');

module.exports = async function verifyHybridFranchise(page) {
    const { resolveRelationshipGraph } = await import('../franchise-resolver.mjs');
    const { normalizeRelationshipEdge, normalizeNode } = require('../server/providers/anilist');
    const production = (id, mal, title) => ({
        id: 'entry-' + id, title, provider: 'AniList', providerType: 'ANIME', externalId: id,
        providerIds: { anilist: id, mal }, mediaType: { id: 'anime', label: 'Anime' }, category: 'Anime',
        progressUnit: { id: 'episodes', label: 'ep' }, format: 'TV', total: 12, current: 3, rating: 7, review: 'keep'
    });
    const first = production('7001', null, 'Hybrid anchor'), selected = production('7002', '902', 'Hybrid special');
    selected.total = null;
    const member = (id, fields = {}) => ({ provider: 'shikimori', mediaType: 'anime', providerId: id, malId: id,
        franchiseKey: 'fixture', format: 'tv', status: 'released', continuations: [], ...fields });
    first.shikimoriIdentity = member('901', { anilistId: '7001', airedEpisodeCount: null, observedAt: new Date().toISOString() });
    const api = name => '**/api/anime/' + name + '?**';
    const calls = [];
    let inventoryStatus = 'released', announcement = false, outage = false, identityOutage = false;
    let refreshedAiredCount = 1180;
    let stall, started;
    await page.route(api('search'), route => route.fulfill({ json: { ok: true, results: [selected], warnings: [] } }));
    await page.route(api('franchise-identities'), route => {
        const query = new URL(route.request().url()).searchParams;
        calls.push(['identity', query.get('malIds'), query.get('anilistIds')]);
        if (identityOutage) return route.fulfill({ status: 503, json: { ok: false, error: { message: 'Fixture identity outage' } } });
        const malIds = (query.get('malIds') || '').split(',').filter(Boolean);
        const anilistIds = (query.get('anilistIds') || '').split(',').filter(Boolean);
        const mappings = anilistIds.map(id => ({ anilistId: id, malId: id === '7001' ? '901' : '903' }));
        const ids = [...malIds, ...mappings.map(row => row.malId)];
        return route.fulfill({ json: { ok: true, mappings,
            identities: [...new Set(ids)].map(id => member(id, {
                airedEpisodeCount: id === '901' || id === '903' ? refreshedAiredCount : id === '902' ? 1 : null,
                observedAt: new Date().toISOString()
            })) } });
    });
    await page.route(api('franchise-inventory'), async route => {
        calls.push(['inventory']);
        if (stall) { started(); await stall; }
        if (outage) return route.fulfill({ status: 503, json: { ok: false, error: { message: 'Fixture outage' } } });
        return route.fulfill({ json: { ok: true, inventory: {
            provider: 'shikimori', mediaType: 'anime', franchiseKey: 'fixture', identity: member('901'),
            members: [member('901'), member('902', { format: 'special' }), member('903', { status: inventoryStatus })],
            observedAt: new Date().toISOString(), inventoryComplete: true, issues: [], freshnessHours: 24
        } } });
    });
    await page.route(api('relationships'), async route => {
        const q = new URL(route.request().url()).searchParams;
        calls.push(['graph', q.get('scope')]);
        const root = { id: Number(q.get('id')), type: 'ANIME', status: 'FINISHED', format: 'TV' };
        const target = { id: 7003, type: 'ANIME', status: 'NOT_YET_RELEASED', format: null, idMal: null };
        const node = normalizeNode(root);
        const graph = await resolveRelationshipGraph(node, async () => ({ node, edges: !announcement ? [] :
            [normalizeRelationshipEdge(root, { node: target, relationType: 'SEQUEL' })],
            observation: { ...node, observedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 30000).toISOString() }
        }), { directOnly: true });
        return route.fulfill({ json: { ok: true, graph } });
    });
    const records = () => page.evaluate(() => JSON.parse(localStorage.getItem('mv_local_media')));
    const refresh = () => page.evaluate(() => window.refreshFranchiseOfficialStatus('category', 'Anime', 'entry-7001'));
    const auto = () => page.locator('[data-media-row="series"][data-item-id="entry-7001"] select[aria-label^="Series Status"]').first();
    const displayed = async status => assert.match(await auto().locator('option[value="Automatic"]').innerText(), new RegExp(status));
    first.total = null;
    await page.addInitScript(() => {
        if (localStorage.getItem('hybrid-pause-auto-refresh') === '1') {
            Object.defineProperty(document, 'hidden', { value: true, configurable: true });
        }
    });
    await page.evaluate(item => {
        localStorage.setItem('mv_local_media', JSON.stringify([item]));
        localStorage.setItem('hybrid-pause-auto-refresh', '1');
    }, first);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#keep-card-cat-Anime').getByRole('button', { name: 'Add', exact: true }).click();
    await page.locator('#wiz-query').fill(selected.title);
    await page.locator('#wiz-results button').first().click();
    await page.locator('#wiz-relationships').getByText(/Verified Shikimori/).first().waitFor();
    assert.deepEqual(calls, [['graph', 'direct'], ['identity', '902', '7001']]);
    await page.locator('#wiz-save').click();
    await page.locator('#add-wizard').waitFor({ state: 'hidden' });
    const grouped = await records();
    assert.equal(grouped.length, 2);
    assert.deepEqual([grouped[0].current, grouped[0].rating, grouped[0].review], [3, 7, 'keep']);
    assert.equal(grouped[0].total, null);
    assert.equal(grouped[0].shikimoriIdentity.anilistId, '7001');
    assert.equal(grouped[0].airedEpisodeCount, 1180);
    assert.equal(grouped[1].total, null);
    assert.equal(grouped[1].airedEpisodeCount, 1);
    const seriesRow = page.locator('[data-media-row="series"][data-item-id="entry-7001"]');
    await seriesRow.getByText('6/≥1181 ep').waitFor();
    assert.doesNotMatch(await seriesRow.innerText(), /Aired so far/);
    await seriesRow.getByText('In Progress').waitFor();
    assert.equal(grouped[1].franchise.parentRef.itemId, first.id);
    refreshedAiredCount = 1181;
    await refresh();
    await displayed('Over');
    assert.equal((await records())[0].airedEpisodeCount, 1181);
    assert.equal((await records())[0].total, null);
    await seriesRow.getByText('6/≥1182 ep').waitFor();
    assert.deepEqual(calls.filter(([kind]) => kind === 'graph'), [['graph','direct'], ['graph','direct'], ['graph','direct']]);
    identityOutage = true;
    await refresh();
    assert.equal((await records())[0].airedEpisodeCount, 1181, 'An identity outage must preserve the last valid aired count.');
    identityOutage = false;
    inventoryStatus = 'anons';
    await refresh();
    await displayed('Ongoing');
    // Simulate reopening after the eligibility interval on disposable storage.
    await page.evaluate(() => {
        const items = JSON.parse(localStorage.getItem('mv_local_media'));
        const snapshot = items[0].franchise.inventoryEvidence;
        snapshot.observedAt = new Date(Date.now() - 3 * 86400000).toISOString();
        snapshot.refreshAfter = new Date(Date.now() - 2 * 86400000).toISOString();
        localStorage.setItem('mv_local_media', JSON.stringify(items));
        localStorage.removeItem('hybrid-pause-auto-refresh');
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await displayed('Ongoing');
    outage = true;
    announcement = true;
    await refresh();
    await displayed('Ongoing');
    assert.equal((await records())[0].franchise.statusRefresh.outcome, 'partially verified');
    outage = false;
    inventoryStatus = 'released';
    await auto().selectOption('Over');
    announcement = true;
    await refresh();
    assert.equal((await records())[0].franchise.officialStatusOverride, 'Over');
    await displayed('Ongoing');
    await auto().selectOption('Automatic');
    await displayed('Ongoing');
    announcement = false;
    await refresh();
    await displayed('Over');
    assert.equal((await records()).length, 2);
    assert.equal((await records())[0].current, 3);
    await seriesRow.getByRole('button', { name: 'Expand series' }).click();
    const seriesChild = page.locator(`[data-media-row="member"][data-item-id="${grouped[1].id}"]`);
    await seriesChild.getByText('/ 1 ep').waitFor();
    assert.equal(await seriesChild.locator('.media-row-progress > span').last().getAttribute('title'),
        'Episodes aired so far; final total is unknown');
    await seriesRow.getByRole('button', { name: 'Collapse series' }).click();

    let finish;
    const pending = new Promise(resolve => { started = resolve; });
    stall = new Promise(resolve => { finish = resolve; });
    inventoryStatus = 'ongoing';
    await page.evaluate(() => { window.refreshFranchiseOfficialStatus('category', 'Anime', 'entry-7001'); });
    await pending;
    await page.evaluate(() => {
        const items = JSON.parse(localStorage.getItem('mv_local_media'));
        for (const item of items) item.franchise.groupId = 'new-group';
        items[0].review = 'edited during refresh';
        localStorage.setItem('mv_local_media', JSON.stringify(items));
    });
    finish();
    await refresh();
    const final = await records();
    assert.equal(final[0].review, 'edited during refresh');
    assert.equal(final[0].franchise.inventoryEvidence.status, 'Over');
    const beforeEdit = calls.length;
    await page.evaluate(() => window.updateListItemProgressInline('category', 'Anime', 'entry-7001', '4'));
    assert.equal(calls.length, beforeEdit, 'Inline progress and rendering must use local data.');

    await page.clock.install();
    await page.evaluate(() => {
        const items = JSON.parse(localStorage.getItem('mv_local_media'));
        delete items[0].franchise.statusRefresh;
        const saved = items[0].franchise.inventoryEvidence;
        saved.observedAt = new Date(Date.now() - 3 * 86400000).toISOString();
        saved.refreshAfter = new Date(Date.now() - 2 * 86400000).toISOString();
        localStorage.setItem('mv_local_media', JSON.stringify(items));
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#keep-card-cat-Anime [data-media-row="series"]').first().scrollIntoViewIfNeeded();
    await page.evaluate(() => Object.defineProperty(document, 'hidden', { value: true, configurable: true }));
    await page.clock.fastForward(24_000);
    assert.equal(calls.length, beforeEdit, 'Hidden pages must defer refresh.');
    await page.evaluate(() => { delete document.hidden; });
    const scheduled = new Promise(resolve => { started = resolve; });
    stall = new Promise(resolve => { finish = resolve; });
    await page.clock.fastForward(12_000);
    await Promise.race([scheduled, new Promise((_, reject) => {
        const timer = setTimeout(() => reject(Error('Visible Series did not refresh')), 5000); timer.unref();
    })]);
    const activeCount = calls.length;
    await page.clock.fastForward(24_000);
    assert.equal(calls.length, activeCount, 'Scheduler must hold one active refresh while the provider is pending.');
    finish();
    await refresh();
    await displayed('Ongoing');
    console.log('PASS hybrid exact mapping, bounded grouping, reload, outage, cross-provider overrides, status transitions and stale-write protection');
    console.log('PASS hidden-page deferral, single active background refresh and zero inline progress requests');

    stall = null;
    inventoryStatus = 'released';
    await page.setViewportSize({ width: 1365, height: 1900 });
    await page.evaluate(items => localStorage.setItem('mv_local_media', JSON.stringify([
        { id: 'manual', title: 'First visible row', category: 'Anime', order: 0 },
        { id: 'manual-series', title: 'No provider identity', category: 'Anime', order: 1,
            franchise: { role: 'parent', groupId: 'manual-series' } },
        ...items.map((item, index) => ({ ...item, order: index + 2 }))
    ])), grouped);
    await page.reload({ waitUntil: 'domcontentloaded' });
    const series = page.locator('#keep-card-cat-Anime [data-media-row="series"][data-item-id="entry-7001"]');
    await series.waitFor();
    await displayed('Unknown');
    const start = calls.length;
    await page.clock.fastForward(12_000);
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('mv_local_media'))
        .some(item => item.franchise?.inventoryEvidence?.status === 'Over'), null, { timeout: 5000 });
    await displayed('Over');
    assert.equal(await series.locator('[aria-expanded]').getAttribute('aria-expanded'), 'false');
    assert.deepEqual(calls.slice(start), [['inventory'], ['graph', 'direct'], ['graph', 'direct']]);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await displayed('Over');
    await page.clock.fastForward(24_000);
    assert.equal(calls.length, start + 3, 'Fresh Series status should restore without a request.');
    console.log('PASS first scheduled turn verifies an unresolved collapsed Series ahead of unrelated rows and restores fresh status');

    await page.evaluate(() => localStorage.setItem('mv_local_media', JSON.stringify([{
        id: 'standalone', title: 'Standalone anime', category: 'Anime', provider: 'AniList', providerType: 'ANIME',
        externalId: '7003', providerIds: { anilist: '7003', mal: '903' }, mediaType: { id: 'anime', label: 'Anime' },
        progressUnit: { id: 'episodes', label: 'ep' }, total: null, current: 0, airingStatus: 'Unknown',
        shikimoriIdentity: { provider: 'shikimori', mediaType: 'anime', providerId: '903', malId: '903',
            anilistId: '7003', franchiseKey: 'fixture', status: 'ongoing', format: 'tv', episodes: null,
            airedEpisodeCount: 1180, observedAt: new Date().toISOString() }
    }])));
    await page.reload({ waitUntil: 'domcontentloaded' });
    const standaloneRow = page.locator('[data-media-row="item"][data-item-id="standalone"]');
    await standaloneRow.getByText('/ 1180 ep').waitFor();
    assert.equal(await standaloneRow.locator('.media-row-progress > span').last().getAttribute('title'),
        'Episodes aired so far; final total is unknown');
    assert.doesNotMatch(await standaloneRow.innerText(), /Aired so far/);
    assert.equal(await page.evaluate(() => Object.hasOwn(JSON.parse(localStorage.getItem('mv_local_media'))[0], 'airedEpisodeCount')), false);
    console.log('PASS nested legacy count renders as a secondary display total; grouped refresh preserves counts through outages');

    await page.evaluate(() => {
        localStorage.setItem('mv_local_media', '[]');
        localStorage.setItem('mv_user_custom_lists', '[]');
        localStorage.setItem('mv_wishlist_store', '{}');
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    const addSelected = async card => {
        const identityCalls = calls.filter(([kind]) => kind === 'identity').length;
        await card.getByRole('button', { name: 'Add', exact: true }).click();
        await page.locator('#wiz-query').fill(selected.title);
        await page.locator('#wiz-results button').first().click();
        await page.locator('#wiz-relationships').getByText('There are no saved entries to match in this list.').waitFor();
        await page.locator('#wiz-ratings button').first().click();
        await page.locator('#wiz-save').click();
        await page.locator('#add-wizard').waitFor({ state: 'hidden' });
        assert.ok(calls.filter(([kind]) => kind === 'identity').length > identityCalls,
            'Empty destinations must request identity metadata for the selected anime.');
    };
    const primaryCard = page.locator('#keep-card-cat-Anime');
    await addSelected(primaryCard);
    await primaryCard.getByText('/ 1 ep').waitFor();
    const primaryRecord = (await records())[0];
    assert.equal(primaryRecord.airedEpisodeCount, 1);
    const wishlistCard = page.locator('#keep-card-wishlist-Anime');
    await addSelected(wishlistCard);
    await wishlistCard.getByText('/ 1 ep').waitFor();
    const wishlistRecord = await page.evaluate(() => JSON.parse(localStorage.getItem('mv_wishlist_store')).Anime.items[0]);
    assert.equal(wishlistRecord.airedEpisodeCount, 1);
    await page.locator('#new-custom-list-title').fill('Aired Count Regression');
    await page.getByTitle('Create New List').click();
    const customId = await page.evaluate(() => JSON.parse(localStorage.getItem('mv_user_custom_lists'))[0].id);
    const customCard = page.locator(`#keep-card-clist-${customId}`);
    await customCard.getByRole('button', { name: 'Add', exact: true }).waitFor();
    await addSelected(customCard);
    await customCard.getByText('/ 1 ep').waitFor();
    const customRecord = await page.evaluate(() => JSON.parse(localStorage.getItem('mv_user_custom_lists'))[0].items[0]);
    assert.equal(customRecord.airedEpisodeCount, 1);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator(`[data-media-row="item"][data-item-id="${primaryRecord.id}"]`).getByText('/ 1 ep').waitFor();
    await page.locator(`[data-media-row="item"][data-item-id="${wishlistRecord.id}"]`).getByText('/ 1 ep').waitFor();
    await page.locator(`[data-media-row="item"][data-item-id="${customRecord.id}"]`).getByText('/ 1 ep').waitFor();
    await page.locator('#keep-card-cat-Anime').getByRole('button', { name: 'Expand list' }).click();
    const fullscreen = page.locator('#expanded-list-dialog');
    await fullscreen.waitFor();
    await fullscreen.locator(`[data-media-row="item"][data-item-id="${primaryRecord.id}"]`).getByText('/ 1 ep').waitFor();
    await fullscreen.getByRole('button', { name: 'Close list' }).click();
    console.log('PASS effective totals persist and render in primary, Wishlist, custom, fullscreen and Series child rows');

    const fixture = (id, providerId, title, total, airedEpisodeCount) => ({
        id, title, category: 'Anime', provider: 'AniList', providerType: 'ANIME', externalId: providerId,
        providerIds: { anilist: providerId, mal: providerId }, mediaType: { id: 'anime', label: 'Anime' },
        progressUnit: { id: 'episodes', label: 'ep' }, current: 0, rating: 0, total, airedEpisodeCount
    });
    await page.evaluate(items => localStorage.setItem('mv_local_media', JSON.stringify(items)), [
        fixture('known-total', '8001', 'Known total wins', 12, 1180),
        fixture('zero-total', '8002', 'Zero total falls back', 0, 1180),
        fixture('unspecified-total', '8003', 'Unspecified total falls back', undefined, 12345),
        fixture('missing-count', '8004', 'Missing count stays unknown', null, undefined)
    ]);
    await page.reload({ waitUntil: 'domcontentloaded' });
    const displayRow = id => page.locator(`[data-media-row="item"][data-item-id="${id}"]`);
    await displayRow('known-total').getByText('/ 12 ep').waitFor();
    await displayRow('zero-total').getByText('/ 1180 ep').waitFor();
    await displayRow('unspecified-total').getByText('/ 12345 ep').waitFor();
    await displayRow('missing-count').getByText('/ — ep').waitFor();
    assert.doesNotMatch(await displayRow('known-total').innerText(), /Aired so far/);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('mv_local_media'))[0].total), 12,
        'Display fallback must not replace the persisted final total.');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('mv_local_media'))[1].total), 0,
        'Display fallback must not rewrite a zero/unknown final total.');
};

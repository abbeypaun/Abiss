const assert = require('node:assert/strict');
const { normalizeNode, normalizeRelationshipEdge } = require('../server/providers/anilist');

module.exports = async function verifyGrouping(page, baseUrl) {
    const { resolveRelationshipGraph } = await import('../franchise-resolver.mjs');
    const parts = [
        ['2025', 'Darker than Black', 25], ['7338', 'Origins', 4],
        ['6573', 'Gemini of the Meteor', 12], ['4182', 'Beneath Cherry Blossoms', 1]
    ].map(([id, title, total]) => ({
        id: 'legacy-' + id, provider: 'AniList', providerType: 'ANIME', externalId: id,
        providerIds: { anilist: id, mal: id }, title, total, category: 'Anime', releaseStatus: 'FINISHED',
        releaseObservedAt: new Date().toISOString(), mediaType: { id: 'anime' }, current: 0, review: 'original note'
    }));
    const noise = Array.from({ length: 28 }, (_, index) => ({
        id: 'old-' + index, provider: 'AniList', providerType: 'ANIME', externalId: String(90000 + index),
        category: 'Anime', current: 2, rating: 7, title: 'Unresolved ' + index
    }));
    const key = 'darker_than_black';
    const identity = (id, franchiseKey = key) => ({ provider: 'shikimori', mediaType: 'anime',
        providerId: id, malId: id, franchiseKey, observedAt: new Date().toISOString() });
    let selected, directTarget, outage = false;
    const batches = [], scopes = [];
    await page.route('**/api/anime/search?**', route => route.fulfill({ json: { ok: true, results: [selected] } }));
    await page.route('**/api/anime/franchise-identities?**', route => {
        const query = new URL(route.request().url()).searchParams;
        const ids = name => (query.get(name) || '').split(',').filter(Boolean);
        const mal = ids('malIds'), ani = ids('anilistIds');
        batches.push([...mal, ...ani]);
        assert.ok(mal.length + ani.length <= 25);
        if (outage) return route.fulfill({ status: 503, json: { ok: false } });
        const mappings = ani.filter(id => parts.some(part => part.externalId === id)).map(id => ({ anilistId: id, malId: id }));
        const identities = [...mal, ...mappings.map(row => row.malId)].filter(id => parts.some(part => part.externalId === id)).map(id => identity(id));
        return route.fulfill({ json: { ok: true, identities, mappings } });
    });
    await page.route('**/api/anime/relationships?**', async route => {
        const query = new URL(route.request().url()).searchParams;
        scopes.push(query.get('scope'));
        if (outage) return route.fulfill({ status: 503, json: { ok: false, error: { message: 'Fixture outage' } } });
        const raw = id => ({ id: Number(id), type: 'ANIME', status: 'FINISHED', format: 'TV' });
        const root = query.get('id');
        const graph = await resolveRelationshipGraph(normalizeNode(raw(root)), (_type, id) => ({
            node: normalizeNode(raw(id)), edges: id === root && directTarget
                ? [normalizeRelationshipEdge(raw(id), { relationType: 'SIDE_STORY', node: raw(directTarget) })] : []
        }), { directOnly: query.get('scope') === 'direct', pathOnly: query.get('scope') === 'paths',
            pathTargets: (query.get('targets') || '').split(',').filter(Boolean).map(id => normalizeNode(raw(id))) });
        return route.fulfill({ json: { ok: true, graph } });
    });
    const read = () => page.evaluate(() => JSON.parse(localStorage.getItem('mv_local_media')));
    const seed = async items => {
        await page.evaluate(rows => localStorage.setItem('mv_local_media', JSON.stringify(rows)), items);
        await page.reload({ waitUntil: 'domcontentloaded' });
    };
    const card = page.locator('#keep-card-cat-Anime');
    const select = async item => {
        selected = item;
        await card.getByRole('button', { name: 'Add', exact: true }).click();
        const before = [batches.length, scopes.length];
        await page.locator('#wiz-query').fill(item.title);
        const result = page.locator('#wiz-results button').first();
        await result.waitFor();
        assert.deepEqual([batches.length, scopes.length], before, 'typing only searches');
        await result.click();
        await page.waitForFunction(() => !document.querySelector('#wiz-relationships').textContent.startsWith('Checking'));
    };
    const save = async label => {
        await page.locator('#add-wizard').getByRole('button', { name: label, exact: true }).click();
        await page.locator('#add-wizard').waitFor({ state: 'hidden' });
    };
    await page.goto(baseUrl);
    await seed([...noise, { ...parts[0], providerIds: { anilist: parts[0].externalId } }]);
    directTarget = parts[0].externalId;
    await select({ ...parts[1], providerIds: { anilist: parts[1].externalId } });
    assert.ok(batches.at(-1).includes(parts[0].externalId) && batches.at(-1).includes(parts[1].externalId));
    await save('Add to Library');
    directTarget = null;
    for (const item of [parts[3], parts[2]]) { await select(item); await save('Add to Library'); }
    await page.reload();
    const records = await read(), group = records.filter(record => record.franchise);
    assert.deepEqual(records.slice(0, noise.length).map(x => [x.id, x.current, x.rating]), noise.map(x => [x.id, x.current, x.rating]));
    assert.equal(group.length, 4);
    assert.equal(new Set(group.map(x => x.franchise.groupId)).size, 1);
    assert.equal(group.reduce((sum, item) => sum + item.total, 0), 42);
    assert.ok(group.every(x => x.providerIds.mal === x.externalId && x.shikimoriIdentity.franchiseKey === key));
    assert.equal(group[0].id, parts[0].id);
    assert.equal(group[0].review, 'original note');
    console.log('PASS related legacy record after 28 unresolved IDs, missing MAL mappings, four additions and reload');

    await seed([noise[0]]);
    outage = true;
    await select(parts[0]); await save('Add without grouping');
    const saved = (await read()).at(-1);
    assert.equal(saved.groupingIndependent, undefined);
    outage = false;
    await page.reload();
    await select(parts[1]); await save('Add to Library');
    assert.equal((await read()).at(-1).franchise.parentRef.itemId, saved.id);
    console.log('PASS temporary provider outage and later grouping under the same saved item');

    const other = { ...parts[2], shikimoriIdentity: identity(parts[2].externalId, 'different') };
    await seed([{ ...parts[0], shikimoriIdentity: identity(parts[0].externalId) }, other]);
    directTarget = other.externalId;
    await select(parts[1]);
    assert.match(await page.locator('#wiz-relationships').innerText(), /conflict/i);
    assert.equal(await page.getByRole('button', { name: /^Attach to/ }).count(), 0);
    assert.equal((await read()).length, 2);
    await save('Add independently');
    assert.equal((await read()).at(-1).groupingIndependent, true);
    console.log('PASS contradictory provider keys block attachment and preserve deliberate separation');
};

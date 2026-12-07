const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');

const port = '3952';
const baseUrl = `http://localhost:${port}`;
const browserPath = process.env.ABISS_BROWSER_PATH
    || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';

async function waitForServer(child) {
    for (let attempt = 0; attempt < 50; attempt += 1) {
        if (child.exitCode !== null) throw new Error('The Abiss test server exited before becoming ready.');
        try {
            const response = await fetch(`${baseUrl}/api/health`);
            if (response.ok && (await response.json()).ok) return;
        } catch { /* The server is still starting. */ }
        await new Promise(resolve => setTimeout(resolve, 200));
    }
    throw new Error(`The Abiss test server did not become ready at ${baseUrl}/api/health.`);
}

function seriesFixture() {
    const cover = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="56" height="84"><rect width="56" height="84" fill="#53477c"/></svg>')}`;
    const media = (id, title, current, total, order, fields = {}) => ({
        id, title, category: 'Anime', current, total, order, rating: 7, image: cover, ...fields
    });
    const parent = media('black', 'Darker than Black', 25, 25, 0, {
        epLength: 24,
        franchise: { role: 'parent', groupId: 'black-series', displayTitle: 'Darker than Black', rating: 9, officialStatusOverride: 'Upcoming' }
    });
    const child = media('origins', 'Darker than Black: Origins', 4, 4, 1, {
        franchise: { role: 'child', groupId: 'black-series', parentRef: { scope: 'library', containerId: 'primary', itemId: 'black' } }
    });
    const catalogue = Array.from({ length: 10 }, (_, index) =>
        media(`fixture-${index}`, `Catalogue entry ${index + 1}`, 0, 12, index + 3));
    catalogue[0].franchise = { role: 'parent', groupId: 'fixture-series', displayTitle: 'Catalogue entry 1' };
    const secondChild = media('fixture-0-child', 'Catalogue entry 1: Part 2', 0, 12, 4, {
        franchise: { role: 'child', groupId: 'fixture-series', parentRef: { scope: 'library', containerId: 'primary', itemId: 'fixture-0' } }
    });
    const frieren = media('frieren', 'Frieren', 10, 28, 2, {
        provider: 'AniList', airingStatus: 'upcoming', releaseStatus: 'NOT_YET_RELEASED', status: 'Completed', seriesStatus: 'finished',
        statusAutomation: { overrides: { status: true, seriesStatus: true } }
    });
    return [parent, child, frieren, ...catalogue, secondChild];
}

async function verifySeriesRows(page) {
    await page.evaluate(items => localStorage.setItem('mv_local_media', JSON.stringify(items)), seriesFixture());
    await page.reload({ waitUntil: 'domcontentloaded' });
    const card = page.locator('#keep-card-cat-Anime');
    const series = card.locator('[data-media-row="series"][data-item-id="black"]');
    await series.waitFor();
    assert.match(await series.innerText(), /29\/29 ep[\s\S]*Completed/);
    assert.equal(await series.getByLabel('Series Rating for Darker than Black').inputValue(), '9');
    assert.equal(await series.locator('img').count(), 1);
    await series.getByLabel('Series Rating for Darker than Black').selectOption('8');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('mv_local_media'))[0].franchise.rating === 8);
    const release = series.getByLabel('Series Status for Darker than Black');
    assert.equal(await release.inputValue(), 'Ongoing');
    assert.deepEqual(await release.locator('option').evaluateAll(options => options.map(option => option.value)), ['Automatic', 'Ongoing', 'Over', 'Unknown']);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('mv_local_media'))[0].franchise.officialStatusOverride), 'Upcoming');
    await release.selectOption('Unknown');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('mv_local_media'))[0].franchise.officialStatusOverride === 'Unknown');
    await series.getByLabel('Series Status for Darker than Black').selectOption('Automatic');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('mv_local_media'))[0].franchise.officialStatusOverride === null);
    await series.getByRole('button', { name: 'Expand series' }).click();
    const members = card.locator('[data-media-row="member"]');
    assert.equal(await members.count(), 2);
    assert.equal(await members.locator('[draggable="true"]').count(), 0);
    assert.equal(await members.nth(0).getByLabel('Rating for Darker than Black', { exact: true }).inputValue(), '7');
    assert.equal((await members.nth(0).locator('.media-row-description').boundingBox()).x,
        (await members.nth(1).locator('.media-row-description').boundingBox()).x);
    page.once('dialog', confirmation => confirmation.accept());
    await members.nth(0).getByRole('button', { name: 'Delete Darker than Black', exact: true }).click();
    assert.equal(await card.locator('[popovertarget]').count(), 0);
    const arrow = await series.getByRole('button', { name: 'Collapse series' }).boundingBox();
    const cover = await series.locator('.media-row-cover').boundingBox();
    assert.ok(arrow.x < cover.x && cover.x - (arrow.x + arrow.width) < 14);
    await page.waitForFunction(() => document.querySelector('#toast-title').textContent === 'Cannot delete parent');
    const calls = [];
    const collect = request => { if (new URL(request.url()).pathname.startsWith('/api/')) calls.push(request.url()); };
    page.on('request', collect);
    const originRow = members.nth(1);
    const origins = originRow.getByRole('spinbutton');
    assert.equal(await originRow.getByRole('button', { name: 'Increase progress for Darker than Black: Origins' }).isDisabled(), true);
    await originRow.getByRole('button', { name: 'Decrease progress for Darker than Black: Origins' }).press('Enter');
    await page.waitForFunction(() => document.querySelector('[data-item-id="origins"] .media-row-value').textContent === 'In Progress');
    await originRow.getByRole('button', { name: 'Increase progress for Darker than Black: Origins' }).click();
    await page.waitForFunction(() => document.querySelector('[data-item-id="origins"] .media-row-value').textContent === 'Completed');
    await origins.fill('-1');
    await origins.press('Tab');
    await page.waitForFunction(() => document.querySelector('#toast-msg').textContent.includes('0 or more'));
    assert.equal(await origins.inputValue(), '4');
    await origins.fill('5');
    await origins.press('Tab');
    await page.waitForFunction(() => document.querySelector('#toast-msg').textContent.includes('cannot exceed'));
    assert.equal(await origins.inputValue(), '4');
    await origins.fill('3');
    await origins.press('Tab');
    await page.waitForFunction(() => document.querySelector('.media-row-series .media-row-value').textContent === 'In Progress');
    assert.match(await series.innerText(), /28\/29 ep/);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('mv_local_media'))[0].epLength), 24);
    page.off('request', collect);
    assert.deepEqual(calls, []);
    console.log('PASS shared series rows, equal nesting, independent rating and progress validation');
}

async function verifyExpandedList(page) {
    const compact = page.locator('#keep-card-cat-Anime');
    const dialog = page.locator('#expanded-list-dialog');
    const topRows = (card) => card.locator('[data-media-row="item"], [data-media-row="series"]');
    const search = dialog.getByRole('textbox', { name: 'Search items in this list' });
    const open = compact.getByRole('button', { name: 'Expand list' });
    assert.equal(await topRows(compact).count(), 12);
    const compactRows = compact.locator('.media-list-rows');
    const compactScroll = await compactRows.evaluate(rows => ({
        clientHeight: rows.clientHeight,
        scrollHeight: rows.scrollHeight
    }));
    assert.ok(compactScroll.scrollHeight > compactScroll.clientHeight);
    await compactRows.evaluate(rows => { rows.scrollTop = rows.scrollHeight; });
    assert.equal(await compact.locator('[data-item-id="fixture-9"]').isVisible(), true);
    await compactRows.evaluate(rows => { rows.scrollTop = 0; });
    await open.click();
    await dialog.waitFor();
    assert.equal(await topRows(dialog).count(), 12);
    assert.equal(await search.evaluate(input => document.activeElement === input), true);
    assert.equal(await page.locator('html').evaluate(html => getComputedStyle(html).overflow), 'hidden');
    await search.fill('Catalogue entry 10');
    assert.equal(await topRows(dialog).count(), 1);
    await dialog.getByLabel('Rating for Catalogue entry 10').selectOption('6');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('mv_local_media')).find(item => item.id === 'fixture-9').rating === 6);
    await search.fill('');
    await dialog.getByRole('button', { name: 'In Progress', exact: true }).click();
    assert.equal(await topRows(dialog).count(), 12);
    assert.equal(await dialog.getByRole('button', { name: 'Upcoming', exact: true }).count(), 0);
    await dialog.getByRole('button', { name: 'Ongoing', exact: true }).click();
    assert.equal(await topRows(dialog).count(), 1);
    assert.equal(await topRows(dialog).first().getAttribute('data-item-id'), 'frieren');
    assert.equal(await topRows(dialog).first().locator('.media-row-value').innerText(), 'In Progress');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('mv_local_media')).find(item => item.id === 'frieren').releaseStatus), 'NOT_YET_RELEASED');
    await dialog.getByRole('button', { name: 'Ongoing', exact: true }).click();

    const series = dialog.locator('[data-media-row="series"][data-item-id="black"]');
    const frieren = dialog.locator('[data-item-id="frieren"]');
    assert.equal(await series.getByRole('button', { name: 'Collapse series' }).count(), 1);
    await series.getByRole('button', { name: 'Reorder Darker than Black' }).dragTo(frieren);
    await page.waitForFunction(() => document.querySelector('#expanded-media-card [data-media-row]')?.dataset.itemId === 'frieren');
    assert.equal(await topRows(compact).first().getAttribute('data-item-id'), 'frieren');
    await series.getByRole('button', { name: 'Collapse series' }).click();
    await series.getByRole('button', { name: 'Reorder Darker than Black' }).dragTo(frieren);
    await page.waitForFunction(() => document.querySelector('#expanded-media-card [data-media-row]')?.dataset.itemId === 'black');
    const otherSeries = dialog.locator('[data-media-row="series"][data-item-id="fixture-0"]');
    await series.getByRole('button', { name: 'Reorder Darker than Black' }).dragTo(otherSeries);
    await page.waitForFunction(() => document.querySelector('#expanded-media-card [data-media-row]')?.dataset.itemId === 'frieren');
    await series.getByRole('button', { name: 'Reorder Darker than Black' }).dragTo(frieren);
    await page.waitForFunction(() => document.querySelector('#expanded-media-card [data-media-row]')?.dataset.itemId === 'black');
    const handle = series.getByRole('button', { name: 'Reorder Darker than Black' });
    await handle.press('ArrowDown');
    await page.waitForFunction(() => document.querySelector('#expanded-media-card [data-media-row]')?.dataset.itemId === 'frieren');
    await handle.press('ArrowUp');
    await page.waitForFunction(() => document.querySelector('#expanded-media-card [data-media-row]')?.dataset.itemId === 'black');
    await frieren.getByRole('button', { name: 'Edit Frieren', exact: true }).click();
    const editor = page.locator('#media-modal');
    await editor.waitFor();
    await editor.getByLabel('Title', { exact: true }).fill('Frieren: Beyond Journey’s End');
    await editor.locator('button[type="submit"]').click();
    await editor.waitFor({ state: 'hidden' });
    await compact.getByText('Frieren: Beyond Journey’s End', { exact: true }).waitFor({ state: 'attached' });

    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
    const wizard = page.locator('#add-wizard');
    await wizard.waitFor();
    await wizard.getByRole('button', { name: 'Add manually', exact: true }).first().click();
    await page.locator('#wiz-title').fill('Full list addition');
    await page.locator('#wiz-total').fill('12');
    await page.locator('#wiz-current').fill('13');
    assert.equal(await page.locator('#wiz-total').inputValue(), '12');
    assert.equal(await page.locator('#wiz-current').inputValue(), '13');
    await page.locator('#wiz-save').click();
    await page.getByText('Progress cannot exceed the total of 12.', { exact: true }).waitFor();
    await page.locator('#wiz-current').fill('0');
    await page.locator('#wiz-save').click();
    await wizard.waitFor({ state: 'hidden' });
    assert.equal(await topRows(dialog).count(), 13);

    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.activeElement === document.querySelector('#keep-card-cat-Anime .media-list-expand'));
    await open.click();
    await dialog.getByRole('button', { name: 'Close list' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await open.click();
    assert.equal(await topRows(dialog).first().getAttribute('data-item-id'), 'black');
    assert.equal(await topRows(dialog).count(), 13);
    await search.fill('Catalogue entry 10');
    assert.equal(await dialog.getByLabel('Rating for Catalogue entry 10').inputValue(), '6');
    await dialog.getByRole('button', { name: 'Close list' }).click();
    console.log('PASS full-list search, filters, editing, Add, drag, persistence and keyboard focus');
}

async function verifyListScrollingAndAppearance(page) {
    const makeItems = count => {
        const items = Array.from({ length: count }, (_, index) => ({
            id: `scroll-${index + 1}`,
            title: `Scroll entry ${index + 1}`,
            category: 'Anime',
            current: 0,
            total: 24,
            order: index,
            rating: 0
        }));
        if (count === 50) {
            items[24].franchise = { role: 'parent', groupId: 'scroll-series', displayTitle: 'Scroll entry 25' };
            for (let index = 0; index < 2; index += 1) {
                items.push({
                    id: `scroll-child-${index + 1}`,
                    title: `Scroll series part ${index + 1}`,
                    category: 'Anime',
                    current: 0,
                    total: 12,
                    order: count + index,
                    franchise: {
                        role: 'child',
                        groupId: 'scroll-series',
                        parentRef: { scope: 'library', containerId: 'primary', itemId: 'scroll-25' }
                    }
                });
            }
        }
        return items;
    };
    const topRows = card => card.locator('[data-media-row="item"], [data-media-row="series"]');
    let heightAtTen;
    let heightAtTwelve;

    for (const count of [5, 10, 12, 50]) {
        await page.evaluate(items => localStorage.setItem('mv_local_media', JSON.stringify(items)), makeItems(count));
        await page.reload({ waitUntil: 'domcontentloaded' });
        const compact = page.locator('#keep-card-cat-Anime');
        const rows = compact.locator('.media-list-rows');
        assert.equal(await topRows(compact).count(), count);
        const dimensions = await rows.evaluate(element => ({
            clientHeight: element.clientHeight,
            scrollHeight: element.scrollHeight,
            cardHeight: element.closest('.media-list-card').getBoundingClientRect().height
        }));
        if (count < 10) assert.ok(dimensions.scrollHeight <= dimensions.clientHeight);
        if (count >= 10) assert.ok(dimensions.scrollHeight > dimensions.clientHeight);
        if (count === 10) heightAtTen = dimensions.cardHeight;
        if (count === 12) {
            assert.equal(dimensions.cardHeight, heightAtTen);
            heightAtTwelve = dimensions.cardHeight;
        }
        if (count === 50) {
            assert.equal(dimensions.cardHeight, heightAtTen);
            assert.equal(dimensions.cardHeight, heightAtTwelve);
            await rows.evaluate(element => { element.scrollTop = element.scrollHeight; });
            assert.equal(await rows.evaluate(element => {
                const row = element.querySelector('[data-item-id="scroll-50"]');
                const area = element.getBoundingClientRect();
                const bounds = row.getBoundingClientRect();
                return bounds.top >= area.top && bounds.bottom <= area.bottom;
            }), true);
        }
    }

    const compact = page.locator('#keep-card-cat-Anime');
    await compact.getByRole('button', { name: 'Expand list' }).click();
    const dialog = page.locator('#expanded-list-dialog');
    const fullRows = dialog.locator('.media-list-rows');
    assert.equal(await topRows(dialog).count(), 50);
    const fullDimensions = await fullRows.evaluate(element => ({
        clientHeight: element.clientHeight,
        scrollHeight: element.scrollHeight
    }));
    assert.ok(fullDimensions.scrollHeight > fullDimensions.clientHeight);
    await fullRows.evaluate(element => { element.scrollTop = element.scrollHeight; });
    assert.equal(await fullRows.evaluate(element => {
        const row = element.querySelector('[data-item-id="scroll-50"]');
        const area = element.getBoundingClientRect();
        const bounds = row.getBoundingClientRect();
        return bounds.top >= area.top && bounds.bottom <= area.bottom;
    }), true);
    await fullRows.evaluate(element => { element.scrollTop = 0; });
    const viewport = page.viewportSize();
    await page.mouse.move(viewport.width - 1, viewport.height - 1);

    const search = dialog.getByRole('textbox', { name: 'Search items in this list' });
    for (const theme of ['dark', 'light']) {
        await page.evaluate(mode => { document.documentElement.dataset.themeMode = mode; }, theme);
        await page.mouse.move(viewport.width - 1, viewport.height - 1);
        const rowStyles = await dialog.evaluate(() => ['scroll-1', 'scroll-11'].map(id => {
            const row = document.querySelector(`#expanded-media-card [data-item-id="${id}"]`);
            const style = getComputedStyle(row);
            return { backgroundColor: style.backgroundColor, opacity: style.opacity, filter: style.filter };
        }));
        assert.equal(rowStyles[0].backgroundColor, rowStyles[1].backgroundColor);
        assert.notEqual(rowStyles[0].backgroundColor, 'rgba(0, 0, 0, 0)');
        assert.equal(rowStyles[0].opacity, '1');
        assert.equal(rowStyles[1].opacity, '1');
        assert.equal(rowStyles[0].filter, 'none');
        assert.equal(rowStyles[1].filter, 'none');

        const series = dialog.locator('[data-media-row="series"][data-item-id="scroll-25"]');
        await series.getByRole('button', { name: 'Expand series' }).click();
        const members = series.locator('xpath=..').locator('[data-media-row="member"]');
        assert.equal(await members.count(), 3);
        const memberBackgrounds = await members.evaluateAll(rows => rows.map(row => getComputedStyle(row).backgroundColor));
        assert.equal(memberBackgrounds[0], memberBackgrounds[1]);
        await series.getByRole('button', { name: 'Collapse series' }).click();

        await search.fill('Scroll entry 49');
        assert.equal(await topRows(dialog).count(), 1);
        await search.fill('');

        const firstTwo = await topRows(dialog).evaluateAll(rows => rows.slice(0, 2).map(row => row.dataset.itemId));
        await dialog.locator(`[data-item-id="${firstTwo[0]}"]`).getByRole('button', { name: /Reorder/ })
            .dragTo(dialog.locator(`[data-item-id="${firstTwo[1]}"]`));
        await page.waitForFunction(expected => document.querySelector('#expanded-media-card [data-media-row]')?.dataset.itemId === expected, firstTwo[1]);
        await fullRows.evaluate(element => { element.scrollTop = 0; });
    }

    await page.evaluate(() => {
        const card = document.querySelector('#expanded-media-card');
        card.dataset.listBackgroundMode = 'image';
        card.style.setProperty('--list-background-image', 'linear-gradient(135deg, #446688, #aa6677)');
    });
    const imageBackground = await dialog.evaluate(() => {
        const card = document.querySelector('#expanded-media-card');
        const row = id => getComputedStyle(card.querySelector(`[data-item-id="${id}"]`)).backgroundColor;
        return {
            background: getComputedStyle(card).backgroundImage,
            firstRow: row('scroll-1'),
            eleventhRow: row('scroll-11')
        };
    });
    assert.match(imageBackground.background, /linear-gradient/);
    assert.equal(imageBackground.firstRow, imageBackground.eleventhRow);
    assert.notEqual(imageBackground.firstRow, 'rgba(0, 0, 0, 0)');
    await dialog.getByRole('button', { name: 'Close list' }).click();
    console.log('PASS 5/10/12/50-row scrolling, fixed long-list dimensions and themed row appearance');
}

async function verifyIndependentLists(page) {
    const make = (externalId, title, total) => ({
        provider: 'AniList', providerType: 'ANIME', externalId, title, total,
        releaseStatus: total == null ? 'NOT_YET_RELEASED' : 'FINISHED', hasUpcomingContinuation: title === 'Frieren Season 2',
        mediaType: { id: 'anime', label: 'Anime' }, progressUnit: { id: 'episodes', label: 'ep' }
    });
    const frieren = make('154587', 'Frieren', 28);
    const sequel = make('182255', 'Frieren Season 2', 10);
    const future = make('209939', 'Frieren Season 3', null);
    const entries = [frieren, sequel, future];
    const { resolveRelationshipGraph } = await import('../franchise-resolver.mjs');
    const nodes = entries.map(({ externalId, releaseStatus }) => ({ provider: 'anilist', providerType: 'ANIME', providerId: externalId, releaseStatus }));
    const requests = [];
    await page.route('**/api/anime/search?**', route => {
        const selected = entries.find(item => new URL(route.request().url()).searchParams.get('q') === item.title);
        return route.fulfill({ json: { ok: true, results: selected ? [selected] : [] } });
    });
    await page.route('**/api/anime/relationships?**', async route => {
        const query = new URL(route.request().url()).searchParams;
        const id = query.get('id'), scope = query.get('scope');
        const root = nodes.find(node => node.providerId === id);
        if (!root) return route.fallback();
        requests.push({ id, scope });
        const graph = await resolveRelationshipGraph(root, (_type, providerId) => {
            const index = nodes.findIndex(node => node.providerId === providerId);
            const node = nodes[index];
            const observedAt = Date.now() - 1000;
            const observation = { ...node, observedAt: new Date(observedAt).toISOString(), expiresAt: new Date(observedAt + 30_000).toISOString() };
            const edges = [index - 1, index + 1].filter(i => nodes[i]).map(i => {
                const target = nodes[i], follows = i > index;
                return { source: node, target, sourceNode: node, targetNode: target, rawRelationType: follows ? 'SEQUEL' : 'PREQUEL',
                    direction: follows ? 'target-follows-source' : 'target-precedes-source', relationVersion: 3, policy: 'automatic',
                    provenance: { provider: 'anilist', sourceId: node.providerId, targetId: target.providerId } };
            });
            return { node, edges, observation };
        }, {
            directOnly: scope === 'direct', pathOnly: scope === 'paths', continuationOnly: scope === 'continuation',
            pathTargets: (query.get('targets') || '').split(',').map(id => nodes.find(node => node.providerId === id)).filter(Boolean)
        });
        return route.fulfill({ json: { ok: true, graph } });
    });
    await page.evaluate(() => {
        localStorage.setItem('mv_local_media', '[]');
        localStorage.setItem('mv_wishlist_store', '{}');
        localStorage.setItem('mv_user_custom_lists', JSON.stringify([{ id: 'weekend', title: 'Weekend', category: 'Anime', items: [] }]));
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    const primary = page.locator('#keep-card-cat-Anime');
    const wishlist = page.locator('#keep-card-wishlist-Anime');
    const custom = page.locator('#keep-card-clist-weekend');
    const wizard = page.locator('#add-wizard');
    const select = async (card, title, duplicate = false) => {
        await card.getByRole('button', { name: 'Add', exact: true }).click();
        await page.locator('#wiz-query').fill(title);
        const result = page.locator('#wiz-results button').first();
        await result.waitFor();
        assert.equal((await result.innerText()).includes('Already in this list'), duplicate);
        await result.click();
        await page.waitForFunction(() => !document.querySelector('#wiz-relationships').textContent.startsWith('Checking'));
    };
    const add = async (card, title, { duplicate = false, grouped = false, current = 0, rate = false } = {}) => {
        await select(card, title, duplicate);
        assert.equal((await page.locator('#wiz-relationships').innerText()).includes('Add will group'), grouped);
        await page.locator('#wiz-current').fill(String(current));
        if (rate) await page.locator('#wiz-ratings button').nth(1).click();
        await page.locator('#wiz-save').click();
        if (duplicate) {
            await page.locator('#wiz-error').getByText(/already in/).waitFor();
            await page.keyboard.press('Escape');
        }
        await wizard.waitFor({ state: 'hidden' });
    };
    const stores = () => page.evaluate(() => ({
        primary: JSON.parse(localStorage.getItem('mv_local_media')),
        wishlist: JSON.parse(localStorage.getItem('mv_wishlist_store')).Anime.items,
        custom: JSON.parse(localStorage.getItem('mv_user_custom_lists'))[0].items
    }));

    await add(primary, frieren.title, { current: 28, rate: true });
    await add(wishlist, sequel.title);
    await add(wishlist, frieren.title, { grouped: true });
    await add(custom, frieren.title, { current: 15 });
    await add(primary, frieren.title, { duplicate: true });
    const originals = await stores();
    const records = Object.values(originals).map(items => items.find(item => item.externalId === frieren.externalId));
    assert.equal(new Set(records.map(item => item.id)).size, 3);
    assert.deepEqual(records.map(item => [item.current, item.rating]), [[28, 9], [0, 0], [15, 0]]);
    await custom.getByLabel('Rating for Frieren').selectOption('4');
    const progress = custom.getByLabel('Episodes watched for Frieren');
    await progress.fill('16');
    await progress.press('Tab');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('mv_user_custom_lists'))[0].items[0].current === 16);
    const edited = await stores();
    assert.equal(edited.custom[0].rating, 4);
    assert.deepEqual(edited.primary, originals.primary);
    assert.deepEqual(edited.wishlist, originals.wishlist);
    page.once('dialog', confirmation => confirmation.accept());
    await custom.getByRole('button', { name: 'Delete Frieren', exact: true }).click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('mv_user_custom_lists'))[0].items.length === 0);
    await add(primary, sequel.title, { grouped: true });
    const grouped = await stores();
    assert.notEqual(grouped.primary[0].franchise.groupId, grouped.wishlist[0].franchise.groupId);
    assert.equal(grouped.primary[1].franchise.parentRef.itemId, grouped.primary[0].id);
    assert.equal(grouped.wishlist[1].franchise.parentRef.itemId, grouped.wishlist[0].id);
    await wishlist.getByRole('button', { name: 'Expand series' }).click();
    const member = wishlist.locator(`[data-media-row="member"][data-item-id="${grouped.wishlist[1].id}"]`);
    await member.getByRole('button', { name: 'Edit Frieren', exact: true }).click();
    await page.locator('#media-modal').getByRole('button', { name: 'Remove from Series', exact: true }).click();
    await page.locator('#media-modal').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => !JSON.parse(localStorage.getItem('mv_wishlist_store')).Anime.items.some(item => item.franchise));
    assert.equal((await stores()).primary[1].franchise.parentRef.itemId, grouped.primary[0].id);
    console.log('PASS three independent Frieren records, same-list duplicate protection and independent series formation');
    assert.equal(grouped.primary[0].franchise.continuationProof.active.providerId, future.externalId);
    assert.equal(grouped.primary.length, 2);
    assert.match(await primary.getByLabel('Series Status for Frieren').locator('option[value="Automatic"]').textContent(), /Ongoing/);
    await primary.getByRole('button', { name: 'Expand series' }).click();
    const itemStatus = primary.getByLabel('Item Status for Frieren Season 2', { exact: true });
    assert.match(await itemStatus.locator('option[value="Automatic"]').textContent(), /Over/);
    await itemStatus.selectOption('Unknown');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('mv_local_media'))[1].statusAutomation.overrides.airingStatus);
    const seriesMember = primary.locator(`[data-media-row="member"][data-item-id="${grouped.primary[1].id}"]`);
    await seriesMember.getByRole('button', { name: 'Edit Frieren Season 2', exact: true }).click();
    const itemEditor = page.locator('#media-modal');
    await itemEditor.getByLabel('Item Status', { exact: true }).selectOption('Automatic');
    await itemEditor.locator('button[type="submit"]').click();
    await itemEditor.waitFor({ state: 'hidden' });
    assert.match(await itemStatus.locator('option:checked').textContent(), /Over/);
    assert.equal((await stores()).primary[1].statusAutomation.overrides.airingStatus, false);

    const resetPrimary = items => page.evaluate(items => localStorage.setItem('mv_local_media', JSON.stringify(items)), items);
    const standalone = grouped.primary.map(({ franchise, ...item }) => item);
    await resetPrimary(standalone.slice(0, 1));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await select(primary, sequel.title);
    const before = requests.length;
    await page.evaluate(() => { const now = Date.now.bind(Date); Date.now = () => now() + 31_000; });
    await page.locator('#wiz-save').click();
    await wizard.waitFor({ state: 'hidden' });
    assert.equal(requests.length - before, 1);
    assert.equal((await stores()).primary[1].franchise.role, 'child');

    await resetPrimary(standalone.slice(1));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await select(primary, future.title);
    assert.match(await page.locator('#wiz-relationships').innerText(), /Add will group/);
    await resetPrimary(standalone);
    await page.locator('#wiz-save').click();
    await page.getByText('Saved entries or verified relationships changed.', { exact: false }).waitFor();
    assert.equal((await stores()).primary.length, 2);
    await wizard.getByRole('button', { name: 'Attach to Frieren Season 2', exact: true }).click();
    await wizard.waitFor({ state: 'hidden' });
    const checked = (await stores()).primary;
    assert.equal(checked[0].franchise, undefined);
    assert.equal(checked[2].franchise.parentRef.itemId, checked[1].id);
    assert.equal(checked[2].total, null);
    assert.ok(requests.some(request => request.id === future.externalId && request.scope === 'paths'));

    await resetPrimary(standalone.slice(0, 1));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await add(primary, future.title, { grouped: true });
    const indirect = (await stores()).primary;
    assert.equal(indirect.length, 2);
    assert.equal(indirect[1].franchise.parentRef.itemId, indirect[0].id);
    assert.equal(indirect[1].franchise.relationship.evidence.length, 2);

    await resetPrimary(standalone.slice(0, 1));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await select(primary, sequel.title);
    await resetPrimary([]);
    await page.getByRole('button', { name: 'Add to Library', exact: true }).click();
    await page.getByText('Saved entries or verified relationships changed.', { exact: false }).waitFor();
    assert.equal((await stores()).primary.length, 0);
    await page.getByRole('button', { name: 'Add independently', exact: true }).click();
    await wizard.waitFor({ state: 'hidden' });
    const detached = (await stores()).primary;
    assert.equal(detached.length, 1);
    assert.equal(detached[0].franchise, undefined);
    console.log('PASS raw Item Status, overrides, unsaved continuation, indirect grouping, expiry and concurrent anchor changes');
}


async function verifyMixedLibraryGrouping(page) {
    const { resolveRelationshipGraph } = await import('../franchise-resolver.mjs');
    const chain = [
        ['101922', 'Demon Slayer', 26], ['112151', 'Mugen Train Movie', 1], ['142329', 'Entertainment District Arc', 11],
        ['145139', 'Swordsmith Village Arc', 11], ['166240', 'Hashira Training Arc', 8], ['178788', 'Infinity Castle', 1],
        ['195200', 'Infinity Castle Part 2', 1], ['195201', 'Infinity Castle Part 3', 1]
    ];
    const providerItem = ([id, title, total]) => ({
        id: 'mixed-' + id, title, total, current: 0, category: 'Anime', provider: 'AniList', providerType: 'ANIME',
        externalId: id, providerIds: { anilist: id }, releaseStatus: 'FINISHED',
        mediaType: { id: 'anime', label: 'Anime' }, progressUnit: { id: 'episodes', label: 'ep' }
    });
    const unrelated = [
        ['20', 'Naruto', 220], ['1735', 'Naruto: Shippuden', 500], ['269', 'Bleach', 366],
        ['2025', 'Darker than Black', 25], ['6573', 'Gemini of the Meteor', 12],
        ['154587', 'Frieren', 28], ['182255', 'Frieren Season 2', 10],
        ['171018', 'DAN DA DAN', 12], ['185660', 'DAN DA DAN Season 2', 12], ['1535', 'Death Note', 37]
    ].map(providerItem);
    const entries = chain.map(providerItem);
    const nodes = entries.map(item => ({ provider: 'anilist', providerType: 'ANIME', providerId: item.externalId, releaseStatus: 'FINISHED' }));
    let failCompeting = false;
    const searchRoute = /\/api\/anime\/search\?/;
    const relationshipRoute = /\/api\/anime\/relationships\?/;
    const lookups = [];
    await page.route(searchRoute, route => {
        const title = new URL(route.request().url()).searchParams.get('q');
        const found = entries.find(item => item.title === title);
        return found ? route.fulfill({ json: { ok: true, results: [found] } }) : route.fallback();
    });
    await page.route(relationshipRoute, async route => {
        const query = new URL(route.request().url()).searchParams;
        const root = nodes.find(node => node.providerId === query.get('id'));
        if (!root) return route.fallback();
        const scope = query.get('scope');
        lookups.push(scope);
        if (scope === 'paths' && failCompeting) {
            return route.fulfill({ status: 504, json: { ok: false, error: { message: 'Fixture timed out' } } });
        }
        const graph = await resolveRelationshipGraph(root, (_type, id) => {
            const index = nodes.findIndex(node => node.providerId === id);
            const node = nodes[index];
            const edges = [index - 1, index + 1].filter(i => nodes[i]).map(i => {
                const target = nodes[i], follows = i > index;
                return { source: node, target, sourceNode: node, targetNode: target, rawRelationType: follows ? 'SEQUEL' : 'PREQUEL',
                    direction: follows ? 'target-follows-source' : 'target-precedes-source', relationVersion: 3, policy: 'automatic',
                    provenance: { provider: 'anilist', sourceId: node.providerId, targetId: target.providerId } };
            });
            return { node, edges };
        }, {
            directOnly: scope === 'direct', pathOnly: scope === 'paths', maxDepth: 4, maxRequests: scope === 'direct' ? 1 : 8,
            pathTargets: (query.get('targets') || '').split(',').filter(Boolean).map(providerId => ({ ...root, providerId }))
        });
        return route.fulfill({ json: { ok: true, graph } });
    });
    const card = page.locator('#keep-card-cat-Anime');
    const wizard = page.locator('#add-wizard');
    const seed = async items => {
        await page.evaluate(items => localStorage.setItem('mv_local_media', JSON.stringify(items)), items);
        await page.reload({ waitUntil: 'domcontentloaded' });
    };
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('mv_local_media')));
    const select = async title => {
        await card.getByRole('button', { name: 'Add', exact: true }).click();
        await page.locator('#wiz-query').fill(title);
        await page.locator('#wiz-results button').first().click();
        await page.waitForFunction(() => !document.querySelector('#wiz-relationships').textContent.startsWith('Checking'));
    };
    const verifyParent = (items, selected, parent) => {
        assert.equal(items.find(item => item.externalId === selected).franchise.parentRef.itemId, parent);
    };
    try {
        await seed([...unrelated, entries[0]]);
        await select(entries[1].title);
        assert.match(await page.locator('#wiz-relationships').innerText(), /Verified direct.*competing-anchor check is incomplete.*4-level limit/s);
        assert.deepEqual(lookups, ['direct', 'paths']);
        await wizard.getByRole('button', { name: 'Add to Library', exact: true }).click();
        await wizard.waitFor({ state: 'hidden' });
        await page.reload({ waitUntil: 'domcontentloaded' });
        verifyParent(await saved(), '112151', entries[0].id);

        await select(entries[2].title);
        assert.match(await page.locator('#wiz-relationships').innerText(), /Verified direct AniList relationship to Demon Slayer/);
        await wizard.getByRole('button', { name: 'Add to Library', exact: true }).click();
        await wizard.waitFor({ state: 'hidden' });
        verifyParent(await saved(), '142329', entries[0].id);

        await seed([...unrelated, entries[0], entries[1]]);
        await select(entries[2].title);
        assert.match(await page.locator('#wiz-relationships').innerText(), /Multiple saved anchors match/);
        assert.equal(await wizard.getByRole('button', { name: /^Attach to / }).count(), 2);
        assert.ok((await saved()).every(item => !item.franchise));
        await wizard.getByRole('button', { name: 'Attach to Mugen Train Movie', exact: true }).click();
        await wizard.waitFor({ state: 'hidden' });
        const split = await saved();
        verifyParent(split, '142329', entries[1].id);
        assert.equal(split.find(item => item.externalId === '101922').franchise, undefined);

        await seed([...unrelated, entries[0]]);
        failCompeting = true;
        await select(entries[1].title);
        assert.match(await page.locator('#wiz-relationships').innerText(), /verified relationship.*verification timed out/s);
        assert.equal(await wizard.getByRole('button', { name: 'Add independently', exact: true }).count(), 1);
        await wizard.getByRole('button', { name: 'Attach to Demon Slayer', exact: true }).click();
        await wizard.waitFor({ state: 'hidden' });
        verifyParent(await saved(), '112151', entries[0].id);
        console.log('PASS mixed-library budget, child-to-parent, verified competing choices, timeout and reload');
    } finally {
        await page.unroute(searchRoute);
        await page.unroute(relationshipRoute);
    }
}

async function verifyRowActions(page) {
    const records = seriesFixture();
    const root = { provider: 'anilist', providerType: 'ANIME', providerId: '2025' };
    const sequel = { ...root, providerId: '7338' };
    Object.assign(records[0], { provider: 'AniList', providerType: 'ANIME', externalId: root.providerId });
    Object.assign(records[1], { provider: 'AniList', providerType: 'ANIME', externalId: sequel.providerId });
    let futureAnnounced = false;
    await page.route(/\/api\/anime\/relationships\?.*id=2025(?:&|$)/, route => {
        const now = Date.now();
        const nodes = [{ ...root, releaseStatus: 'FINISHED' }, { ...sequel, releaseStatus: futureAnnounced ? 'NOT_YET_RELEASED' : 'FINISHED' }];
        return route.fulfill({ json: { ok: true, graph: {
            root, nodes, resolutionScope: 'continuation', complete: !futureAnnounced, issues: futureAnnounced ? [{ code: 'request-limit' }] : [],
            edges: [{ source: root, target: sequel, sourceNode: nodes[0], targetNode: nodes[1], rawRelationType: 'SEQUEL',
                direction: 'target-follows-source', policy: 'automatic', provenance: { provider: 'anilist', sourceId: '2025', targetId: '7338' } }],
            observations: Object.fromEntries(nodes.map(node => [['anilist', 'ANIME', node.providerId].join(':'),
                { ...node, observedAt: new Date(now - (futureAnnounced ? 1000 : 15000)).toISOString(), expiresAt: new Date(now + 60000).toISOString() }]))
        } } });
    });
    const copy = { ...records[2], id: 'wishlist-copy', notes: 'Keep my other copy' };
    await page.evaluate(({ records, copy }) => {
        localStorage.setItem('mv_local_media', JSON.stringify(records));
        localStorage.setItem('mv_wishlist_store', JSON.stringify({ Anime: { title: 'Wishlist', items: [copy] } }));
    }, { records, copy });
    await page.reload({ waitUntil: 'domcontentloaded' });
    const card = page.locator('#keep-card-cat-Anime');
    const series = card.locator('[data-media-row="series"][data-item-id="black"]');
    const action = page.locator('#media-action-dialog');
    const library = () => page.evaluate(() => JSON.parse(localStorage.getItem('mv_local_media')));
    const wishlist = () => page.evaluate(() => JSON.parse(localStorage.getItem('mv_wishlist_store')));
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('mv_wishlist_store')).Anime.items[0]?.mediaType);
    const originalWishlist = await wishlist();

    await series.getByRole('button', { name: 'Edit Darker than Black', exact: true }).click();
    await action.getByRole('button', { name: 'Refresh provider status' }).click();
    const automatic = action.getByLabel('Series Status', { exact: true }).locator('option[value="Automatic"]');
    await automatic.filter({ hasText: 'Over' }).waitFor({ state: 'attached' });
    assert.equal((await library())[0].franchise.terminalReleaseEvidence.resolutionScope, 'continuation');
    futureAnnounced = true;
    await action.getByRole('button', { name: 'Refresh provider status' }).click();
    await automatic.filter({ hasText: 'Ongoing' }).waitFor({ state: 'attached' });
    assert.equal((await library())[0].franchise.continuationProof.active.providerId, '7338');
    await action.getByLabel('Series title', { exact: true }).fill('Darker than Black Collection');
    await action.getByLabel('Series Rating', { exact: true }).selectOption('6');
    await action.getByRole('button', { name: 'Save Series' }).click();
    await action.waitFor({ state: 'hidden' });
    const edited = (await library()).find(item => item.id === 'black');
    assert.equal(edited.title, records[0].title);
    assert.equal(edited.rating, records[0].rating);
    assert.equal(edited.franchise.rating, 6);
    assert.equal(edited.franchise.officialStatusOverride, 'Upcoming');

    const replacement = 'data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%221%22%20height%3D%221%22%2F%3E';
    const changeCover = async (target, name, reset) => {
        await target.getByRole('button', { name: `Change artwork for ${name}` }).click();
        if (reset) {
            await action.getByRole('button', { name: reset }).click();
        } else {
            await action.getByLabel('Cover image URL').fill(replacement);
            await action.getByRole('button', { name: 'Save artwork' }).click();
        }
        await action.waitFor({ state: 'hidden' });
    };
    if (await series.getByRole('button', { name: 'Collapse series' }).count()) {
        await series.getByRole('button', { name: 'Collapse series' }).click();
    }
    await changeCover(series, 'Darker than Black Collection');
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Change artwork for Darker than Black Collection');
    assert.equal(await series.getByRole('button', { name: 'Expand series' }).getAttribute('aria-expanded'), 'false');
    assert.equal((await library())[0].image, records[0].image);
    assert.equal((await library())[0].franchise.artwork, replacement);
    await changeCover(series, 'Darker than Black Collection', 'Reset to automatic');
    assert.equal((await library())[0].franchise.artwork, undefined);
    await series.getByRole('button', { name: 'Expand series' }).click();
    await changeCover(card.locator('[data-media-row="member"][data-item-id="origins"]'), 'Darker than Black: Origins');
    assert.equal((await library())[1].image, replacement);
    assert.equal((await library())[0].image, records[0].image);
    const standalone = card.locator('[data-item-id="frieren"]');
    await changeCover(standalone, 'Frieren');
    assert.equal((await library())[2].image, replacement);
    await changeCover(standalone, 'Frieren', 'Restore original cover');
    assert.equal((await library())[2].image, records[2].image);
    assert.deepEqual(await wishlist(), originalWishlist);

    const before = await library();
    await series.getByRole('button', { name: 'Delete Darker than Black Collection', exact: true }).click();
    assert.match(await action.innerText(), /keeps all 2 media records/);
    await action.getByRole('button', { name: 'Cancel' }).click();
    assert.deepEqual(await library(), before);
    await series.getByRole('button', { name: 'Delete Darker than Black Collection', exact: true }).click();
    await action.getByRole('button', { name: 'Ungroup Series', exact: true }).click();
    await action.waitFor({ state: 'hidden' });
    for (const id of ['black', 'origins']) {
        const { franchise, ...item } = before.find(record => record.id === id);
        assert.deepEqual((await library()).find(record => record.id === id), { ...item, groupingIndependent: true });
    }
    await card.locator('[data-media-row="series"][data-item-id="fixture-0"]')
        .getByRole('button', { name: 'Delete Catalogue entry 1', exact: true }).click();
    assert.match(await action.innerText(), /removes all 2 media records/);
    await action.getByRole('button', { name: 'Delete entire Series' }).click();
    await action.waitFor({ state: 'hidden' });
    const after = await library();
    assert.equal(after.length, before.length - 2);
    assert.equal(after.some(item => ['fixture-0', 'fixture-0-child'].includes(item.id)), false);
    assert.deepEqual(await wishlist(), originalWishlist);
    console.log('PASS direct edits, cover reset, cancellation, whole-series ungroup and confirmed deletion');
}

async function verifyPresentation(page, context) {
    const screenshotDir = process.env.ABISS_SCREENSHOT_DIR;
    const items = seriesFixture();
    const covers = [
        'b2025-ZKVteVzUyFLH.png', 'bx7338-c6Uq5DmlEPVs.png', 'bx154587-qQTzQnEJJ3oB.jpg'
    ];
    if (screenshotDir) {
        fs.mkdirSync(screenshotDir, { recursive: true });
        for (const [index, cover] of covers.entries()) {
            items[index].image = `https://s4.anilist.co/file/anilistcdn/media/anime/cover/${index === 0 ? 'medium' : 'large'}/${cover}`;
        }
        await context.unroute('https://unpkg.com/lucide*');
        await context.unroute('https://fonts.googleapis.com/**');
    }
    const legacy = { ...items[1], id: 'legacy-cross-list', title: 'Archived placement', notes: 'Keep', current: 6, total: 4 };
    const library = [...items, ...Array.from({ length: 140 }, (_, index) => ({
        ...items[4], id: `long-${index}`, title: `Long list entry ${index + 1}`, order: 20 + index
    }))];
    await page.evaluate(({ library, legacy }) => {
        localStorage.setItem('mv_local_media', JSON.stringify(library));
        localStorage.setItem('mv_wishlist_store', JSON.stringify({ Anime: { title: 'Wishlist', items: [legacy] } }));
        localStorage.setItem('mv_theme_preference', 'dark');
        localStorage.setItem('mv_list_prefs', JSON.stringify({
            Anime: { title: 'Watched Anime', theme: 'coral' }
        }));
    }, { library, legacy });
    await page.reload({ waitUntil: 'domcontentloaded' });
    const compact = page.locator('#keep-card-cat-Anime');
    const wishlist = page.locator('#keep-card-wishlist-Anime');
    const dialog = page.locator('#expanded-list-dialog');
    await wishlist.getByRole('button', { name: 'Edit title: Archived placement' }).waitFor();
    assert.match(await wishlist.innerText(), /Progress cannot exceed the total of 4/);
    const storedLegacy = await page.evaluate(() => JSON.parse(localStorage.getItem('mv_wishlist_store')).Anime.items[0]);
    assert.deepEqual(Object.fromEntries(Object.keys(legacy).map(key => [key, storedLegacy[key]])), legacy);
    const series = compact.locator('[data-media-row="series"][data-item-id="black"]');
    await series.getByRole('button', { name: 'Expand series' }).click();
    assert.equal(await compact.locator('[data-media-row="member"]').count(), 2);
    await series.getByRole('button', { name: 'Delete Darker than Black', exact: true }).click();
    const seriesRemoval = page.locator('#media-action-dialog');
    assert.equal(await seriesRemoval.getByRole('button', { name: 'Ungroup Series', exact: true }).isDisabled(), true);
    assert.equal(await seriesRemoval.getByRole('button', { name: 'Delete entire Series' }).isDisabled(), true);
    await seriesRemoval.getByRole('button', { name: 'Cancel' }).click();

    if (screenshotDir) {
        await page.locator('#keep-card-cat-Anime .media-row-cover img').first().evaluate(img => img.decode());
        await compact.locator('.media-list-rows').evaluate(rows => { rows.scrollTop = 0; window.scrollTo(0, 0); });
        const bounds = await compact.locator('.media-list-rows').boundingBox();
        await page.screenshot({ path: path.join(screenshotDir, 'after-media-rows.png'), clip: { ...bounds, height: 360 } });
        const baseline = await context.newPage();
        const baselineFiles = ['abiss.html', 'franchise-model.mjs', 'franchise-resolver.mjs', 'franchise-commit.mjs',
            'status-automation.mjs', 'legacy-import.mjs', 'recovery-backup.mjs'];
        for (const file of baselineFiles) {
            const body = execFileSync('git', ['show', `1f729b6:${file}`], { cwd: path.resolve(__dirname, '..') });
            await baseline.route(`${baseUrl}/${file === 'abiss.html' ? '' : file}`, route => route.fulfill({
                contentType: file === 'abiss.html' ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8', body
            }));
        }
        await baseline.goto(baseUrl, { waitUntil: 'domcontentloaded' });
        const previous = baseline.locator('#keep-card-cat-Anime .media-list-rows');
        await previous.waitFor();
        const oldBounds = await previous.boundingBox();
        await baseline.screenshot({ path: path.join(screenshotDir, 'before-media-rows.png'), clip: { ...oldBounds, height: 360 } });
        await baseline.close();
    }

    await compact.getByRole('button', { name: 'Expand list' }).click();
    assert.equal(await dialog.locator('[data-media-row="item"], [data-media-row="series"]').count(), 152);
    assert.ok(await dialog.locator('.media-list-rows').evaluate(rows => rows.scrollHeight > rows.clientHeight));
    if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, 'fullscreen-dark.png') });
    await dialog.getByRole('textbox', { name: 'Search items in this list' }).fill('Long list entry 140');
    await dialog.getByText('Long list entry 140', { exact: true }).waitFor();
    await dialog.getByRole('button', { name: 'Close list' }).click();

    await page.evaluate(() => { setAppTheme('light'); setListBackgroundColor('category', 'Anime', '#f4c25f'); });
    assert.equal(await compact.getAttribute('data-list-background-mode'), 'color');
    if (screenshotDir) {
        await compact.getByRole('button', { name: 'Expand list' }).click();
        await page.screenshot({ path: path.join(screenshotDir, 'fullscreen-light.png') });
        await dialog.getByRole('button', { name: 'Close list' }).click();
    }
    await compact.getByRole('button', { name: 'Customize list background' }).click();
    await compact.getByRole('button', { name: 'Custom image', exact: true }).click();
    const image = '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="520"><defs><linearGradient id="a"><stop stop-color="#2b748c"/><stop offset="1" stop-color="#e7b480"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#a)"/><circle cx="710" cy="210" r="160" fill="#4367a3" opacity=".55"/></svg>';
    await compact.locator('input[type=file]').setInputFiles({ name: 'background.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(image) });
    await page.waitForFunction(() => document.querySelector('#keep-card-cat-Anime')?.dataset.listBackgroundMode === 'image');
    await page.evaluate(() => { setListBackgroundBlur('category', 'Anime', 7); toggleListCustomizePanel('category', 'Anime'); });
    for (const width of [768, 390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        await compact.getByRole('button', { name: 'Expand list' }).click();
        assert.equal(await dialog.locator('.media-list-card').getAttribute('data-list-background-mode'), 'image');
        assert.equal(await dialog.locator('.media-list-background-layer').evaluate(layer => layer.style.backdropFilter), 'blur(7px)');
        assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
        assert.ok(await dialog.locator('.media-list-rows').evaluate(el => el.scrollWidth <= el.clientWidth));
        if (width === 390) {
            const step = dialog.getByRole('button', { name: 'Decrease progress for Darker than Black: Origins' });
            await step.scrollIntoViewIfNeeded();
            const target = await step.boundingBox();
            assert.ok(target.height >= 24);
            const cdp = await context.newCDPSession(page);
            try {
                await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: target.x + target.width / 2, y: target.y + target.height / 2 }] });
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
                await page.waitForFunction(() => document.querySelector('#expanded-media-card [data-item-id="origins"] input').value === '3');
            } finally {
                await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
                await cdp.detach();
            }
            if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, 'fullscreen-light-mobile.png') });
        }
        await dialog.getByRole('button', { name: 'Close list' }).click();
    }
    await page.evaluate(() => setListBackgroundMode('category', 'Anime', 'cover'));
    await compact.getByRole('button', { name: 'Expand list' }).click();
    assert.equal(await dialog.locator('.media-list-card').getAttribute('data-list-background-mode'), 'image');
    await dialog.getByRole('button', { name: 'Close list' }).click();
    console.log('PASS legacy placement and inconsistent progress preservation, large list, themes and responsive backgrounds');
}

async function verifyDefaultListProtection(page) {
    const background = { mode: 'color', color: '#417acc' };
    const activeSeries = seriesFixture().slice(0, 2);
    await page.evaluate(({ background, activeSeries }) => {
        const item = (id, category) => ({ id, title: id, category, current: 0, total: 1 });
        localStorage.setItem('mv_local_media', JSON.stringify([...activeSeries, item('Disposable Anime', 'Anime'), item('Disposable Show', 'TV Show')]));
        localStorage.setItem('mv_wishlist_store', JSON.stringify({
            Anime: { title: 'Wishlist', background, items: [item('Disposable wish', 'Anime')] },
            'TV Show': { title: 'Wishlist', items: [item('Disposable TV wish', 'TV Show')] },
            'Legacy Notes': { title: 'Wishlist', background, items: [item('Legacy wish', 'Legacy Notes')] }
        }));
        localStorage.setItem('mv_list_prefs', JSON.stringify({
            Anime: { title: 'Renamed Anime', background },
            'Legacy Notes': { title: 'Saved Notes', background }
        }));
        localStorage.setItem('mv_user_custom_lists', JSON.stringify([
            { id: 'optional', title: 'Watched Anime', category: 'Anime', items: [] }
        ]));
        localStorage.setItem('mv_user_categories', JSON.stringify(['Manga Shelf', 'Novel Shelf', 'Legacy Notes']));
        localStorage.setItem('mv_user_category_configs', JSON.stringify({
            'Manga Shelf': { mediaType: { id: 'manga' } },
            'Novel Shelf': { mediaType: { id: 'light-novel' } }
        }));
    }, { background, activeSeries });
    await page.reload({ waitUntil: 'domcontentloaded' });
    const switchCategory = name => page.locator('#category-tabs-bar').getByText(name, { exact: true }).click();
    const compact = (scope, category) => page.locator(`[id="keep-card-${scope}-${encodeURIComponent(category)}"]`);
    const checkDefaults = async category => {
        for (const scope of ['cat', 'wishlist']) {
            const card = compact(scope, category);
            await card.waitFor();
            assert.equal(await card.count(), 1);
            assert.equal(await card.locator('.media-list-header-actions').getByRole('button', { name: /delete|clear all/i }).count(), 0);
        }
        await page.waitForFunction(category => ['mv_list_prefs', 'mv_wishlist_store'].every(key =>
            Object.hasOwn(JSON.parse(localStorage.getItem(key) || '{}'), category)), category);
    };
    const createCategory = async (label, type) => {
        await page.getByRole('button', { name: 'Create New Category' }).click();
        await page.locator('#new-category-name').fill(label);
        await page.locator('#new-category-media-type').selectOption(type);
        if (type === 'custom') await page.locator('#new-category-media-type-custom').fill('Stationery');
        await page.locator('#new-category-form button[type=submit]').click();
        await page.locator('#new-category-modal').waitFor({ state: 'hidden' });
    };

    await checkDefaults('Anime');
    await switchCategory('TV Shows');
    await checkDefaults('TV Show');
    await switchCategory('Anime');
    const snapshot = () => page.evaluate(() => ['mv_local_media', 'mv_wishlist_store', 'mv_list_prefs', 'mv_user_custom_lists', 'mv_user_categories', 'mv_user_category_configs'].map(key => localStorage.getItem(key)));
    const before = await snapshot();
    for (const category of ['Anime', 'TV Show', 'Manga Shelf']) {
        await page.evaluate(async category => {
            await window.clearMainCategoryItems(category);
            await window.clearWishlistItems(category);
            await window.deleteCategory(category);
        }, category);
    }
    assert.deepEqual(await snapshot(), before);
    const primary = compact('cat', 'Anime');
    const wishlist = compact('wishlist', 'Anime');
    assert.equal(await primary.getByLabel('Rename Renamed Anime').inputValue(), 'Renamed Anime');
    for (const card of [primary, wishlist]) assert.equal(await card.getAttribute('data-list-background-mode'), 'color');
    await primary.getByRole('button', { name: 'Expand list' }).click();
    const dialog = page.locator('#expanded-list-dialog');
    await dialog.getByRole('textbox', { name: 'Search items in this list' }).fill('Disposable Anime');
    assert.equal(await dialog.locator('[data-media-row]').count(), 1);
    assert.equal(await dialog.locator('.media-list-header-actions').getByRole('button', { name: /delete|clear all/i }).count(), 0);
    await dialog.getByRole('button', { name: 'Close list' }).click();
    for (const [card, name] of [[primary, 'Disposable Anime'], [wishlist, 'Disposable wish']]) {
        assert.equal(await card.getByRole('button', { name: `Edit ${name}`, exact: true }).count(), 1);
        const remove = card.getByRole('button', { name: `Delete ${name}`, exact: true });
        page.once('dialog', confirmation => confirmation.accept());
        await remove.click();
        await remove.waitFor({ state: 'hidden' });
    }
    const optional = page.locator('#keep-card-clist-optional');
    await optional.getByRole('button', { name: 'Delete list', exact: true }).click();
    await optional.waitFor({ state: 'hidden' });

    for (const [tab, category] of [['Books', 'Book'], ['Games', 'Game'], ['Manga Shelf', 'Manga Shelf'], ['Novel Shelf', 'Novel Shelf']]) {
        await switchCategory(tab);
        await checkDefaults(category);
    }
    await createCategory('Film Shelf', 'movie');
    await checkDefaults('Film Shelf');
    for (const [name, type] of [['Shopping', 'unspecified'], ['Stationery Shelf', 'custom'], ['Manga', 'webtoon']]) {
        await createCategory(name, type);
        assert.equal(await page.locator('#keep-lists-container .media-list-card').count(), 0);
        assert.equal(await page.evaluate(name => ['mv_list_prefs', 'mv_wishlist_store'].some(key =>
            Object.hasOwn(JSON.parse(localStorage.getItem(key) || '{}'), name)), name), false);
    }
    const saved = await snapshot();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await checkDefaults('Anime');
    await switchCategory('Film Shelf');
    await checkDefaults('Film Shelf');
    await switchCategory('Manga Shelf');
    await checkDefaults('Manga Shelf');
    await switchCategory('Legacy Notes');
    assert.equal(await compact('cat', 'Legacy Notes').getByLabel('Rename Saved Notes').inputValue(), 'Saved Notes');
    assert.equal(await compact('wishlist', 'Legacy Notes').getAttribute('data-list-background-mode'), 'color');
    assert.equal(await optional.count(), 0);
    assert.deepEqual(await snapshot(), saved);
    console.log('PASS default-list protection, category initialization, legacy retention, and reload');
}

async function main() {
    if (!fs.existsSync(browserPath)) {
        throw new Error(`Browser executable not found: ${browserPath}. Set ABISS_BROWSER_PATH to an installed Edge or Chromium executable.`);
    }
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'abiss-phase6-browser-'));
    const server = spawn(process.execPath, ['server/index.js'], {
        cwd: path.resolve(__dirname, '..'),
        env: { SystemRoot: process.env.SystemRoot, NODE_ENV: 'test', PORT: port },
        stdio: 'ignore'
    });
    let context;
    try {
        await waitForServer(server);
        context = await chromium.launchPersistentContext(profile, {
            executablePath: browserPath,
            headless: true,
            viewport: { width: 1365, height: 900 }
        });
        await context.route('https://cdn.tailwindcss.com/**', route => route.continue());
        await context.route('https://unpkg.com/lucide*', route => route.fulfill({
            contentType: 'text/javascript', body: 'window.lucide={createIcons(){}};'
        }));
        await context.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }));
        await context.route('https://www.gstatic.com/firebasejs/**/firebase-app.js', route => route.fulfill({
            contentType: 'text/javascript', body: 'export function initializeApp(c){return c;}'
        }));
        await context.route('https://www.gstatic.com/firebasejs/**/firebase-auth.js', route => route.fulfill({
            contentType: 'text/javascript',
            body: 'export function getAuth(){return {};} export function signInAnonymously(){return Promise.resolve({});} export function signInWithCustomToken(){return Promise.resolve({});} export function onAuthStateChanged(){return function(){};}'
        }));
        await context.route('https://www.gstatic.com/firebasejs/**/firebase-firestore.js', route => route.fulfill({
            contentType: 'text/javascript',
            body: 'export function getFirestore(){return {};} export function collection(){return {};} export function doc(){return {};} export function setDoc(){return Promise.resolve();} export function deleteDoc(){return Promise.resolve();} export function onSnapshot(){return function(){};}'
        }));

        const selected = {
            provider: 'AniList', externalId: '30002', providerType: 'MANGA', format: 'MANGA',
            mediaType: { id: 'manga', label: 'Manga' }, progressUnit: { id: 'chapters', label: 'ch' },
            category: 'Manga Shelf', title: 'Browser Fixture Manga', originalTitle: 'Browser Fixture Manga',
            description: 'Disposable browser fixture', total: 240, chapterCount: 240, volumeCount: 42,
            epLength: 0, seriesStatus: 'ongoing', airingStatus: 'ongoing',
            providerIds: { anilist: '30002', mal: null }, providerMetadata: [], seasonInfo: {}, seasons: [],
            score: 8.5, url: '', image: '', tags: []
        };
        await context.addInitScript({ content: `
            if (location.origin === ${JSON.stringify(baseUrl)} && !localStorage.getItem('phase6-browser-seeded')) {
                localStorage.setItem('mv_local_media', '[]');
                localStorage.setItem('mv_user_categories', JSON.stringify(['Manga Shelf']));
                localStorage.setItem('mv_user_category_configs', JSON.stringify({
                    'Manga Shelf': { mediaType: { id: 'manga', label: 'Manga' }, progressUnit: { id: 'chapters', label: 'ch' } }
                }));
                localStorage.setItem('mv_user_custom_lists', '[]');
                localStorage.setItem('mv_wishlist_store', '{}');
                localStorage.setItem('mv_list_prefs', JSON.stringify({ Anime: { title: 'Anime List', theme: 'coral' } }));
                localStorage.setItem('phase6-browser-seeded', '1');
            }
        ` });

        const fallback = { ...selected, externalId: '30003', title: 'Unverified Manga', providerIds: { anilist: '30003' } };
        let releaseOutage;
        const outage = new Promise(resolve => { releaseOutage = resolve; });
        let lookupCount = 0;
        const page = await context.newPage();
        const pageErrors = [];
        const requests = [];
        const relationshipRequests = [];
        page.on('pageerror', error => pageErrors.push(String(error)));
        page.on('request', request => {
            const url = new URL(request.url());
            if (url.pathname === '/api/anime/search') requests.push(url);
            if (url.pathname === '/api/anime/relationships') relationshipRequests.push(url);
        });
        await page.route(`${baseUrl}/api/anime/search?**`, async route => {
            const url = new URL(route.request().url());
            const result = [selected, fallback].find(item => item.title === url.searchParams.get('q'));
            if (!result) return route.continue();
            return route.fulfill({
                contentType: 'application/json',
                body: JSON.stringify({ ok: true, category: 'anime', provider: 'AniList', results: [result], warnings: [], cached: false })
            });
        });
        await page.route(`${baseUrl}/api/anime/relationships?**`, async route => {
            if (++lookupCount === 1) {
                if (new URL(route.request().url()).searchParams.get('id') === fallback.externalId) await outage;
                return route.fulfill({ status: 503, json: { ok: false, error: { message: 'Fixture relationship outage.' } } });
            }
            const root = { provider: 'anilist', providerType: 'MANGA', providerId: fallback.externalId };
            return route.fulfill({ json: { ok: true, graph: {
                root, resolutionScope: 'direct', nodes: [root], edges: [], paths: {}, complete: false,
                issues: [{ code: 'node-fetch-failed' }]
            } } });
        });

        await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
        await page.locator('#category-tabs-bar').getByText('Manga Shelf', { exact: true }).click();
        const card = page.locator('[id="keep-card-cat-Manga%20Shelf"]');
        await card.waitFor({ state: 'visible', timeout: 20000 });
        const selectManga = async title => {
            await card.locator('.media-list-add-form button').click();
            await page.getByRole('tab', { name: 'Manga', exact: true }).click();
            await page.locator('#wiz-query').fill(title);
            await page.locator('#wiz-results button').first().click();
            await page.locator('#wiz-title').waitFor({ state: 'visible' });
        };
        await selectManga(selected.title);
        await page.locator('#wiz-ratings button').nth(2).click();
        await page.getByRole('button', { name: 'Add to Library', exact: true }).click();
        await page.waitForFunction(() => document.querySelector('#add-wizard').classList.contains('hidden'));

        const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('mv_local_media')));
        assert.equal(saved.length, 1, 'Only the entry selected by the user should be added.');
        assert.equal(saved[0].category, 'Manga Shelf', 'The selected custom destination category must be preserved.');
        assert.equal(saved[0].mediaType.id, 'manga');
        assert.equal(saved[0].progressUnit.id, 'chapters');
        assert.equal(saved[0].providerIds.anilist, '30002');
        assert.equal(saved[0].providerType, 'MANGA');
        assert.equal(relationshipRequests.length, 0);
        assert.equal(requests.length, 1);
        assert.equal(requests[0].searchParams.get('type'), 'MANGA');

        await selectManga(fallback.title);
        await page.getByRole('button', { name: 'Add to Library', exact: true }).click();
        releaseOutage();
        await page.locator('#wiz-error').getByText(/retry verification/).waitFor();
        assert.match(await page.locator('#wiz-relationships').innerText(), /Fixture relationship outage/);
        assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('mv_local_media')).length), 1);
        await page.getByRole('button', { name: 'Retry grouping', exact: true }).click();
        await page.locator('#wiz-relationships').getByText(/could not load one or more relationships/).waitFor();
        await page.getByRole('button', { name: 'Add independently', exact: true }).click();
        await page.locator('#add-wizard').waitFor({ state: 'hidden' });
        const after = await page.evaluate(() => JSON.parse(localStorage.getItem('mv_local_media')));
        assert.deepEqual(after.map(item => item.externalId), ['30002', '30003']);
        assert.ok(after.every(item => !item.franchise));
        assert.equal(relationshipRequests.length, 2);
        assert.ok(relationshipRequests.every(url => url.searchParams.get('scope') === 'direct'));
        assert.equal(pageErrors.length, 0, pageErrors.join('\n'));
        console.log('PASS normal Manga Add, explicit independent Add after outage, and grouping retry');
        await verifySeriesRows(page);
        await verifyExpandedList(page);
        await verifyListScrollingAndAppearance(page);
        await verifyIndependentLists(page);
        await verifyMixedLibraryGrouping(page);
        await verifyRowActions(page);
        await verifyPresentation(page, context);
        await verifyDefaultListProtection(page);
        const groupingPage = await context.newPage();
        try { await require('./browser_grouping.cjs')(groupingPage, baseUrl); }
        finally { await groupingPage.close(); }
        await require('./browser_hybrid.cjs')(page);
        assert.deepEqual(pageErrors, []);
    } finally {
        await context?.close();
        server.kill();
        fs.rmSync(profile, { recursive: true, force: true });
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});

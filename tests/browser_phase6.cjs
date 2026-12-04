const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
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

async function main() {
    if (!fs.existsSync(browserPath)) {
        throw new Error(`Browser executable not found: ${browserPath}. Set ABISS_BROWSER_PATH to an installed Edge or Chromium executable.`);
    }
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'abiss-phase6-browser-'));
    const server = spawn(process.execPath, ['server/index.js'], {
        cwd: path.resolve(__dirname, '..'),
        env: { ...process.env, PORT: port },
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
            if (url.searchParams.get('q') !== selected.title) return route.continue();
            return route.fulfill({
                contentType: 'application/json',
                body: JSON.stringify({ ok: true, category: 'anime', provider: 'AniList', results: [selected], warnings: [], cached: false })
            });
        });
        await page.route(`${baseUrl}/api/anime/relationships?**`, route => route.fulfill({
            contentType: 'application/json',
            body: JSON.stringify({
                ok: true,
                provider: 'AniList',
                graph: {
                    graphVersion: 1,
                    resolutionScope: 'direct',
                    root: { provider: 'anilist', providerType: 'MANGA', providerId: '30002' },
                    nodes: [
                        { provider: 'anilist', providerType: 'MANGA', providerId: '30002' },
                        { provider: 'anilist', providerType: 'ANIME', providerId: '10001' }
                    ],
                    edges: [], paths: {}, complete: false,
                    limits: { maxNodes: 25, maxRequests: 1, requests: 1 },
                    issues: [{ code: 'node-limit' }]
                }
            })
        }));

        await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
        await page.locator('#category-tabs-bar').getByText('Manga Shelf', { exact: true }).click();
        const card = page.locator('[id="keep-card-cat-Manga%20Shelf"]');
        await card.waitFor({ state: 'visible', timeout: 20000 });
        await card.locator('.media-list-add-form button').click();
        await page.getByRole('tab', { name: 'Manga', exact: true }).click();
        await page.locator('#wiz-query').fill(selected.title);
        await page.waitForFunction(() => document.querySelectorAll('#wiz-results button').length > 0);
        await page.locator('#wiz-results button').first().click();
        await page.locator('#wiz-title').waitFor({ state: 'visible' });
        await page.locator('#wiz-ratings button').nth(2).click();
        await page.waitForFunction(() => !document.querySelector('#wiz-relationships').textContent.startsWith('Checking verified'));
        assert.match(await page.locator('#wiz-relationships').innerText(), /25-node limit/);
        await page.locator('#wiz-save').click();
        await page.waitForFunction(() => document.querySelector('#add-wizard').classList.contains('hidden'));

        const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('mv_local_media')));
        assert.equal(saved.length, 1, 'Only the entry selected by the user should be added.');
        assert.equal(saved[0].category, 'Manga Shelf', 'The selected custom destination category must be preserved.');
        assert.equal(saved[0].mediaType.id, 'manga');
        assert.equal(saved[0].progressUnit.id, 'chapters');
        assert.equal(saved[0].providerIds.anilist, '30002');
        assert.equal(saved[0].providerType, 'MANGA');
        assert.equal(relationshipRequests.length, 1);
        assert.equal(relationshipRequests[0].searchParams.get('scope'), 'direct');
        assert.match(await page.locator('#toast-msg').innerText(), /25-node limit/);
        assert.equal(requests.length, 1);
        assert.equal(requests[0].searchParams.get('type'), 'MANGA');
        assert.equal(pageErrors.length, 0, pageErrors.join('\n'));
        console.log('PASS custom-category Add Media browser regression (1 selected Manga item saved with its category, type, unit, and AniList identity)');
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

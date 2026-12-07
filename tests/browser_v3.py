# Browser test for v1.2 changes. Run from project root: python3 tests/browser_v3.py
# Needs Playwright + Chromium (set CHROME_PATH if needed). External CDNs/APIs are stubbed.
import json, os, subprocess, sys, tempfile, time
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

PORT = 3941
BASE = f"http://localhost:{PORT}/"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ARTIFACT_DIR = Path(tempfile.mkdtemp(prefix='abiss-browser-v3-'))
results = []

def check(name, cond, detail=""):
    results.append((name, bool(cond), detail))
    print(("PASS " if cond else "FAIL ") + name + ("" if cond or not detail else f"  [{detail}]"))

PNG = bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010806000000"
                    "1f15c4890000000d49444154789c6360f8cfc0f01f0005000201a5f9a8500000000049454e44ae426082")
FIREBASE_STUB = """export function initializeApp(){return {};}
export function getAuth(){return {};}
export function getFirestore(){return {};}
export function signInAnonymously(){return Promise.resolve({});}
export function signInWithCustomToken(){return Promise.resolve({});}
export function onAuthStateChanged(){return ()=>{};}
export function collection(){return {};}
export function doc(){return {};}
export function setDoc(){return Promise.resolve();}
export function deleteDoc(){return Promise.resolve();}
export function onSnapshot(){return ()=>{};}"""

NOW = int(time.time() * 1000)
SEED_ITEMS = [
    {"id": "a1", "userId": "local-user", "title": "Demon Slayer", "category": "Anime", "status": "Reading",
     "seriesStatus": "ongoing", "airingStatus": "ongoing", "current": 10, "total": 26, "epLength": 23, "rating": 9,
     "tier": "", "order": 0, "image": "https://img.test/ds1.png", "tags": [], "review": "", "updatedAt": NOW},
    {"id": "a2", "userId": "local-user", "title": "Mugen Train", "category": "Anime", "status": "Completed",
     "seriesStatus": "finished", "airingStatus": "over", "current": 1, "total": 1, "epLength": 117, "rating": 8,
     "tier": "", "order": 1, "image": "https://img.test/ds2.png", "tags": [], "review": "", "updatedAt": NOW},
    {"id": "b1", "userId": "local-user", "title": "The Hobbit", "category": "Book", "status": "Reading",
     "seriesStatus": "finished", "airingStatus": "over", "current": 0, "total": 366, "epLength": 2, "rating": 8,
     "tier": "", "order": 0, "image": "", "tags": [], "review": "", "updatedAt": NOW, "timeSpentMinutes": 270},
]

def route(r, req):
    u = req.url
    if u.startswith("http://localhost"): return r.continue_()
    if "firebasejs" in u: return r.fulfill(status=200, content_type="application/javascript", body=FIREBASE_STUB)
    if u.startswith("https://cdn.tailwindcss.com"):
        tw = os.environ.get("TAILWIND_JS", "")
        if tw and os.path.exists(tw):
            return r.fulfill(status=200, content_type="application/javascript", body=open(tw).read())
        return r.fulfill(status=200, content_type="application/javascript", body="window.tailwind={};(function(){var s=document.createElement('style');s.textContent='.hidden{display:none!important}';document.head.appendChild(s);})();")
    if u.startswith("https://unpkg.com/lucide"): return r.fulfill(status=200, content_type="application/javascript", body="window.lucide={createIcons(){}};")
    if u.startswith("https://fonts."): return r.fulfill(status=200, content_type="text/css", body="")
    if u.startswith("https://img.test"): return r.fulfill(status=200, content_type="image/png", body=PNG)
    if u.startswith("https://graphql.anilist.co"):
        return r.fulfill(status=200, content_type="application/json", headers={"Access-Control-Allow-Origin": "*"},
                         body=json.dumps({"data": {"Page": {"media": []}}}))
    return r.abort()


def card_css(page):
    """All background/filter styles of the first list card (this version renders backgrounds in child elements)."""
    return page.evaluate("""()=>{const c=document.querySelector("[id^='keep-card-cat-']");if(!c)return '';const out=[];
        for(const e of [c,...c.querySelectorAll('*')]){const cs=getComputedStyle(e);out.push(cs.backgroundImage,cs.backdropFilter,cs.filter,e.getAttribute('style')||'')}
        return out.join(' | ')}""")

srv = subprocess.Popen(["node", "server/index.js"], cwd=ROOT,
                       env={**{k: os.environ[k] for k in ("PATH", "SystemRoot") if k in os.environ}, "PORT": str(PORT), "NODE_ENV": "test"},
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE)
time.sleep(1.2)

try:
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.environ.get("CHROME_PATH") or None, args=["--no-sandbox"])
        ctx = browser.new_context(viewport={"width": 1280, "height": 900})
        ctx.add_init_script(f"if(!sessionStorage.getItem('seeded')){{localStorage.setItem('mv_local_media', JSON.stringify({json.dumps(SEED_ITEMS)})); sessionStorage.setItem('seeded','1');}}")
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.route("**/*", route)
        page.goto(BASE, wait_until="domcontentloaded")
        page.wait_for_timeout(900)

        # ---- 1. Toolbar Add Media removed; wizard still reachable from list
        check("top 'Add Media' button removed", page.locator("main button:has-text('Add Media')").count() == 0)
        check("no page errors on load", not errors, "; ".join(errors)[:300])

        # ---- 4/5. Covers & numbering & drag handles
        rows = page.locator("[draggable=true]")
        check("rows are draggable", rows.count() >= 2, str(rows.count()))
        check("numbering shows 1 and 2", page.locator("#keep-card-cat-Anime .media-list-row-index").all_text_contents() == ["1", "2"])
        check("row shows its cover", page.locator("#keep-card-cat-Anime .media-row-cover img[src='https://img.test/ds1.png']").count() == 1)

        # ---- 2. Manual row has no rating/status controls
        check("manual row has no rating select", page.locator("#keep-card-cat-Anime form select").count() == 0)
        check("manual row has no status toggles", page.locator("#keep-card-cat-Anime form button:has-text('In Progress')").count() == 0)

        # ---- 6. Time: Anime 10 ep x 23 min = 3h 50m
        card_time = lambda: page.locator("#quick-time").inner_text().strip()
        check("Anime total = 5h 47m (10x23 + 1x117)", card_time() == "5h 47m", card_time())
        check("time label shows category", "Anime" in page.locator("#quick-time-label").text_content())

        # Edit episodes watched 10 -> 11 => 253 min = 4h 13m
        ep_input = page.locator(".media-list-row input[type=number]").first
        ep_input.fill("11"); ep_input.press("Tab")
        page.wait_for_timeout(200)
        check("episode edit recalculates (11x23 + 117 = 6h 10m)", card_time() == "6h 10m", card_time())
        ep_input.fill("10"); ep_input.press("Tab")
        page.wait_for_timeout(200)

        # Books: explicit 270 min = 4h 30m; not derived from pages
        page.click("#cat-Book")
        page.wait_for_timeout(300)
        check("Books total = 4h 30m (explicit entry)", card_time() == "4h 30m", card_time())
        check("Books label shows category", "Book" in page.locator("#quick-time-label").text_content())
        book = page.locator("#keep-card-cat-Book")
        book.get_by_role("button", name="Edit The Hobbit", exact=True).click()
        page.locator("#form-time-spent").fill("135")
        page.locator("#media-form button[type=submit]").click()
        page.wait_for_timeout(200)
        check("Books time edit updates card (2h 15m)", card_time() == "2h 15m", card_time())

        # Games: nothing recorded -> 0m
        page.click("#cat-Game")
        page.wait_for_timeout(300)
        check("Games total independent (0m)", card_time() == "0m", card_time())

        # Back to anime; still correct
        page.click("#cat-Anime")
        page.wait_for_timeout(300)
        check("Anime total unchanged after switching (5h 47m)", card_time() == "5h 47m", card_time())

        # ---- 4. Background default: first item cover
        check("default background is themed (no wallpaper)", "ds1" not in card_css(page))

        # "Use current cover" saves a static snapshot of the first cover
        page.locator("button[title='Customize list background']").first.click(); page.wait_for_timeout(200)
        page.locator("button:has-text('Use current cover')").first.click(); page.wait_for_timeout(250)
        check("use current cover applies first item cover", "ds1.png" in card_css(page))

        # Reorder: drag item 2 onto item 1; the saved snapshot must NOT change
        page.evaluate("""() => {
            const dt = { setData(){}, getData(){return ''}, effectAllowed:'move' };
            window.handleListDragStart({ dataTransfer: dt }, 'category', 'Anime', 'a2');
            window.handleListDrop({ preventDefault(){}, dataTransfer: dt }, 'category', 'Anime', 'a1');
        }""")
        page.wait_for_timeout(300)
        check("snapshot cover stays after reorder", "ds1.png" in card_css(page) and "ds2.png" not in card_css(page))
        check("numbering updates after reorder", page.locator("[data-item-id='a2'] .media-list-row-index").inner_text() == "1")
        page.locator("button:has-text('Done')").first.click(); page.wait_for_timeout(150)

        # ---- Option 1: custom color with HEX
        page.locator("button[title='Customize list background']").first.click()
        page.wait_for_timeout(200)
        check("customize panel opens", page.locator("button:has-text('Custom color')").count() == 1)
        page.locator("button:has-text('Custom color')").first.click()
        page.wait_for_timeout(200)
        hexbox = page.locator("input[placeholder='#RRGGBB']").first
        hexbox.fill("#FF5733"); hexbox.press("Enter")
        page.wait_for_timeout(250)
        check("color mode removes image layer", "ds1.png" not in card_css(page))
        hex_applied = page.evaluate("""()=>{const c=document.querySelector("[id^='keep-card-cat-']");return [c,...c.querySelectorAll('*')].some(e=>(e.getAttribute('style')||'').toLowerCase().includes('#ff5733'))}""")
        check("custom HEX applied to list card", hex_applied)

        # ---- Option 2: custom image + blur
        page.locator("button:has-text('Custom image')").first.click()
        page.wait_for_timeout(200)
        page.locator("input[type=file][accept='image/*']").first.set_input_files({
            "name": "bg.png", "mimeType": "image/png", "buffer": PNG})
        page.wait_for_timeout(600)
        style_now = card_css(page)
        check("custom image applied as background", "data:image" in style_now, style_now[:80])
        page.locator("input[type=range]").first.evaluate("el => { el.value = 8; el.dispatchEvent(new Event('input', {bubbles:true})); el.dispatchEvent(new Event('change', {bubbles:true})); }")
        page.wait_for_timeout(200)
        check("blur applied to background layer only", "blur(8px)" in card_css(page))
        check("blur does not touch card text", page.evaluate("getComputedStyle(document.querySelector('#keep-card-cat-Anime button')).filter") == "none")

        # Per-list independence: Game list keeps its own (default) setting
        prefs = page.evaluate("JSON.parse(localStorage.getItem('mv_list_prefs'))")
        check("Anime background stored per list", prefs["Anime"]["background"]["mode"] == "image" and prefs["Anime"]["background"]["blur"] == 8)
        check("other lists unaffected by Anime background", not prefs.get("Book", {}).get("background") and not prefs.get("Game", {}).get("background"))

        page.locator("button:has-text('Done')").first.click()
        page.wait_for_timeout(150)

        # ---- 7. Persistence across refresh (background, no double counting)
        page.reload(wait_until="domcontentloaded"); page.wait_for_timeout(900)
        style_after = card_css(page)
        check("image background persists after refresh", "data:image" in style_after and "blur(8px)" in style_after)
        check("Anime total stable after refresh (5h 47m)", card_time() == "5h 47m", card_time())
        page.reload(wait_until="domcontentloaded"); page.wait_for_timeout(900)
        check("Anime total not double-counted after 2nd refresh", card_time() == "5h 47m", card_time())
        page.click("#cat-Book"); page.wait_for_timeout(300)
        check("Books time persists after refresh (2h 15m)", card_time() == "2h 15m", card_time())
        page.click("#cat-Anime"); page.wait_for_timeout(200)

        # ---- Manual add opens the shared wizard with the typed title
        page.locator("form:has(input[placeholder='Add title...']) input").first.fill("Frieren")
        page.locator("form:has(input[placeholder='Add title...']) button[type=submit]").first.click()
        page.wait_for_timeout(300)
        check("manual Add opens the Add Media wizard", page.locator("#add-wizard").is_visible())
        check("wizard prefilled with typed title", page.input_value("#wiz-query") == "Frieren")
        page.click("#add-wizard button[aria-label='Close']")

        check("no JavaScript page errors during flow", not errors, "; ".join(errors)[:400])
        page.screenshot(path=str(ARTIFACT_DIR / "v3_anime.png"))
        page.click("#cat-Book"); page.wait_for_timeout(300)
        page.screenshot(path=str(ARTIFACT_DIR / "v3_book.png"))
        browser.close()
except Exception as e:
    print("HARNESS ERROR:", repr(e)[:400])
    results.append(("harness", False, repr(e)[:200]))
finally:
    srv.terminate()

passed = sum(1 for _, ok, _ in results if ok)
print(f"\n{passed}/{len(results)} checks passed")
for n, ok, d in results:
    if not ok: print("  FAILED:", n, d)
sys.exit(0 if passed == len(results) else 1)

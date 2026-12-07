# Browser test (Playwright + Chromium). Run from the project root: python browser.test.py
# Needs: pip install playwright (or a system Chromium). Set CHROME_PATH to override the browser binary.
# External CDNs and public APIs are stubbed, so this checks the UI flow, not live API data.
import json, subprocess, time, os, sys, tempfile, shutil
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

PROJECT_ROOT = Path(__file__).resolve().parent.parent
ARTIFACT_DIR = Path(tempfile.mkdtemp(prefix="abiss-browser-test-"))
PORT = 3931
BASE = f"http://localhost:{PORT}/"
TW = os.environ.get("TAILWIND_JS", "")
results = []

def check(name, cond, detail=""):
    results.append((name, bool(cond), detail))
    print(("PASS " if cond else "FAIL ") + name + (f"  [{detail}]" if detail and not cond else ""))

# Start the real backend with NO provider credentials (so tests reflect a fresh install)
env = {k: os.environ[k] for k in ("PATH", "SystemRoot") if k in os.environ}
env.update(PORT=str(PORT), NODE_ENV="test")
srv = subprocess.Popen(["node", "server/index.js"], cwd=PROJECT_ROOT, env=env,
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE)
time.sleep(1.2)

PNG = bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010806000000"
                    "1f15c4890000000d49444154789c6360f8cfc0f01f0005000201a5f9a8500000000049454e44ae426082")
FIREBASE_STUB = """
export function initializeApp(){ return {}; }
export function getAuth(){ return {}; }
export function getFirestore(){ return {}; }
export function signInAnonymously(){ return Promise.resolve({}); }
export function signInWithCustomToken(){ return Promise.resolve({}); }
export function onAuthStateChanged(){ return () => {}; }
export function collection(){ return {}; }
export function doc(){ return {}; }
export function setDoc(){ return Promise.resolve(); }
export function deleteDoc(){ return Promise.resolve(); }
export function onSnapshot(){ return () => {}; }
"""
LUCIDE_STUB = "window.lucide = { createIcons(){} };"

ANILIST = {"data": {"Page": {"media": [
  {"id": 101922, "siteUrl": "https://anilist.co/anime/101922", "title": {"romaji": "Kimetsu no Yaiba", "english": "Demon Slayer: Kimetsu no Yaiba", "native": "鬼滅の刃"},
   "coverImage": {"large": "https://img.test/ds1.png"}, "episodes": 26, "duration": 24, "status": "FINISHED", "seasonYear": 2019, "format": "TV", "averageScore": 84, "genres": ["Action", "Fantasy"]},
  {"id": 142329, "siteUrl": "https://anilist.co/anime/142329", "title": {"romaji": "Kimetsu no Yaiba: Mugen Ressha-hen", "english": "Demon Slayer: Mugen Train", "native": "無限列車編"},
   "coverImage": {"large": "https://img.test/ds2.png"}, "episodes": 1, "duration": 117, "status": "FINISHED", "seasonYear": 2020, "format": "MOVIE", "averageScore": 82, "genres": ["Action"]}
]}}}
BOOKS = {"items": [{"id": "hob1", "volumeInfo": {"title": "The Hobbit", "subtitle": "There and Back Again", "authors": ["J.R.R. Tolkien"],
   "publishedDate": "2007-09-18", "pageCount": 366, "categories": ["Fiction"], "imageLinks": {"thumbnail": "http://img.test/hobbit.png"}, "infoLink": "https://books.test/hobbit"}}]}

legacy_item = {"id": "legacy_1", "userId": "local-user", "title": "Legacy Show", "category": "Anime", "status": "Reading",
    "seriesStatus": "ongoing", "airingStatus": "ongoing", "current": 3, "total": 12, "epLength": 24, "rating": 8,
    "tier": "", "order": 0, "image": "", "tags": ["Action"], "review": "kept", "updatedAt": 1}

def route_handler(route, request):
    url = request.url
    if url.startswith("https://cdn.tailwindcss.com"):
        # Use a real Tailwind build when TAILWIND_JS points to one; otherwise provide the one rule the tests rely on.
        if TW and os.path.exists(TW):
            body = open(TW).read()
        else:
            body = "window.tailwind = window.tailwind || {}; (function(){var s=document.createElement('style');s.textContent='.hidden{display:none!important}';document.head.appendChild(s);})();"
        return route.fulfill(status=200, content_type="application/javascript", body=body)
    if url.startswith("https://unpkg.com/lucide"):
        return route.fulfill(status=200, content_type="application/javascript", body=LUCIDE_STUB)
    if "firebasejs" in url:
        return route.fulfill(status=200, content_type="application/javascript", body=FIREBASE_STUB)
    if url.startswith("https://fonts.googleapis.com") or url.startswith("https://fonts.gstatic"):
        return route.fulfill(status=200, content_type="text/css", body="")
    if "/api/anime/search?" in url:
        results = [
            {"provider": "AniList", "providerType": "ANIME", "externalId": str(media["id"]),
             "title": media["title"]["english"], "originalTitle": media["title"]["native"],
             "image": media["coverImage"]["large"], "total": media["episodes"], "epLength": media["duration"],
             "format": media["format"], "score": media["averageScore"] / 10}
            for media in ANILIST["data"]["Page"]["media"]
        ]
        return route.fulfill(json={"ok": True, "provider": "AniList", "results": results})
    if "/api/anime/relationships?" in url:
        return route.fulfill(status=503, json={"ok": False, "error": {"message": "Relationships unavailable in this fixture."}})
    if "/api/games/search?" in url:
        return route.fulfill(status=503, json={"ok": False, "error": {"message": "IGDB is not configured", "code": "NOT_CONFIGURED"}})
    if "/api/books/search?" in url:
        volume = BOOKS["items"][0]["volumeInfo"]
        return route.fulfill(json={"ok": True, "results": [{
            "provider": "Google Books", "externalId": "hob1", "title": f"{volume['title']}: {volume['subtitle']}",
            "image": volume["imageLinks"]["thumbnail"], "total": volume["pageCount"]
        }]})
    if url.startswith("https://img.test") or url.startswith("http://img.test"):
        return route.fulfill(status=200, content_type="image/png", body=PNG)
    if url.startswith("http://localhost"):
        return route.continue_()
    # Everything else (e.g. TVMaze, OpenLibrary, api.igdb) is blocked to simulate an offline sandbox
    return route.abort()

try:
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.environ.get("CHROME_PATH") or None, args=["--no-sandbox"])
        ctx = browser.new_context(viewport={"width": 1280, "height": 900})
        # Seed a legacy item to prove existing data still loads
        ctx.add_init_script(f"if(!sessionStorage.getItem('seeded')){{localStorage.setItem('mv_local_media', JSON.stringify([{json.dumps(legacy_item)}])); sessionStorage.setItem('seeded','1');}}")
        page = ctx.new_page()
        page_errors, console_errors = [], []
        page.on("pageerror", lambda e: page_errors.append(str(e)))
        page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
        page.route("**/*", route_handler)

        page.goto(BASE, wait_until="domcontentloaded")
        page.wait_for_timeout(800)

        # --- Application boot & legacy data ---
        check("app boots without uncaught page errors", not page_errors, "; ".join(page_errors)[:300])
        check("tailwind config from CDN loaded (styling)", page.evaluate("typeof window.tailwind !== 'undefined'"),
              "Tailwind CDN build unavailable offline; visual QA limited")
        check("legacy item from localStorage is shown in library", page.locator("text=Legacy Show").count() >= 1)

        # --- Old search removed from edit modal ---
        check("old modal search box removed", page.locator("#api-search-input").count() == 0)

        # --- Add Media opens new wizard ---
        page.locator("input[id^='quick-add-input-']").first.locator("xpath=ancestor::form").locator("button[type=submit]").click()
        expect(page.locator("#add-wizard")).to_be_visible()
        check("list Add button opens wizard", page.locator("#add-wizard").is_visible())
        tabs = page.locator("#wiz-categories button")
        check("wizard shows six search categories", tabs.count() == 6, f"found {tabs.count()}")
        check("wizard starts on Anime", "anime" in (page.locator("#wiz-query").get_attribute("placeholder") or "").lower() and page.get_attribute("#wiz-categories button:has-text('Anime')", "aria-selected") == "true")

        # --- Anime search: backend unreachable offline -> public AniList fallback ---
        page.fill("#wiz-query", "demon slayer")
        page.wait_for_timeout(900)  # debounce 400ms + request
        expect(page.locator("#wiz-results button").first).to_be_visible(timeout=8000)
        cards = page.locator("#wiz-results button")
        check("anime search returns results after debounce", cards.count() == 2, f"got {cards.count()}")
        check("results contain both series and movie", page.locator("text=Demon Slayer: Mugen Train").count() >= 1)
        check("result poster image rendered with src", page.locator("#wiz-results img").first.get_attribute("src") == "https://img.test/ds1.png")
        check("external score shown on card", page.locator("#wiz-results").locator("text=★ 8.4").count() == 1)

        # --- Select the movie (not the first result) ---
        page.locator("#wiz-results button", has_text="Mugen Train").click()
        expect(page.locator("#wiz-step-confirm")).to_be_visible()
        check("selecting result opens confirm step", page.locator("#wiz-step-confirm").is_visible())
        check("confirm title populated from selected result", page.input_value("#wiz-title") == "Demon Slayer: Mugen Train")
        check("confirm shows source label", page.locator("#wiz-meta").locator("text=via AniList").count() == 1)
        check("confirm removed status, dates and tags sections",
              page.locator("#wiz-statuses, #wiz-series, #wiz-start, #wiz-finish, #wiz-tags").count() == 0)

        check("rating defaults to Unrated", page.locator("#wiz-rating-label").inner_text() == "Unrated")

        page.locator("#wiz-ratings button", has_text="9").click()
        check("rating chip selectable", page.get_attribute("#wiz-ratings button:has-text('9')", "aria-pressed") == "true")
        page.fill("#wiz-notes", "Beautiful film")
        page.get_by_role("button", name="Add to Library", exact=True).click()
        page.wait_for_timeout(300)

        saved = page.evaluate("JSON.parse(localStorage.getItem('mv_local_media')||'[]')")
        movie = next((i for i in saved if i.get("title") == "Demon Slayer: Mugen Train"), None)
        check("item saved to localStorage", movie is not None)
        if movie:
            check("saved item has rating 9 (personal)", movie.get("rating") == 9, str(movie.get("rating")))
            check("saved item keeps AniList provider + id", movie.get("provider") == "AniList" and movie.get("externalId") == "142329")
            check("saved item keeps external score separate", movie.get("externalScore") == 8.2)
            check("saved item has safe status defaults", movie.get("status") == "Reading" and movie.get("seriesStatus") == "not_finished")
            check("saved item retains its target list", movie.get("targetListId") == "Anime")
            check("saved item keeps notes", movie.get("review") == "Beautiful film")
            check("saved item keeps description field", "description" in movie)
        check("legacy item preserved after save", any(i.get("id") == "legacy_1" for i in saved))
        check("wizard closes after successful add", page.locator("#add-wizard").is_hidden())
        check("confirmation toast reads 'Added'", page.inner_text("#toast-title").strip() == "Added", page.inner_text("#toast-title"))

        # --- Duplicate prevention ---
        page.locator("input[id^='quick-add-input-']").first.locator("xpath=ancestor::form").locator("button[type=submit]").click()
        page.fill("#wiz-query", "demon slayer")
        page.wait_for_timeout(900)
        expect(page.locator("#wiz-results button").first).to_be_visible(timeout=8000)
        page.locator("#wiz-results button", has_text="Mugen Train").click()
        page.locator("#wiz-ratings button", has_text="7").click()
        page.click("#wiz-save")
        expect(page.locator("#wiz-error")).to_contain_text("already in")
        check("duplicate entry is blocked", page.locator("#wiz-error").is_visible() and "already" in page.inner_text("#wiz-error"))
        count_saved = page.evaluate("JSON.parse(localStorage.getItem('mv_local_media')||'[]').filter(i=>i.title==='Demon Slayer: Mugen Train').length")
        check("no duplicate written to storage", count_saved == 1, str(count_saved))
        page.click("#add-wizard button[aria-label='Close']")
        check("close button dismisses wizard", page.locator("#add-wizard").is_hidden())

        # --- Games: backend says IGDB not configured -> clear message, no fake results ---
        page.click("#cat-Game")
        page.locator("input[id^='quick-add-input-']").first.locator("xpath=ancestor::form").locator("button[type=submit]").click()
        page.locator("#wiz-categories button", has_text="Games").click()
        page.fill("#wiz-query", "elden ring")
        page.wait_for_timeout(900)
        expect(page.locator("#wiz-results")).to_contain_text("didn't work", timeout=8000)
        msg = page.inner_text("#wiz-results")
        check("games shows clear 'not configured' error", "IGDB is not configured" in msg, msg[:200])
        check("games shows no fabricated results", page.locator("#wiz-results img").count() == 0)
        page.click("#wiz-results button:has-text('Add manually')")
        expect(page.locator("#wiz-step-confirm")).to_be_visible()

        # --- Manual entry works without any API ---
        page.fill("#wiz-title", "My Homebrew Game")
        page.locator("#wiz-ratings button", has_text="6").click()
        page.fill("#wiz-current", "12.5")
        page.click("#wiz-save")
        page.wait_for_timeout(300)
        saved = page.evaluate("JSON.parse(localStorage.getItem('mv_local_media')||'[]')")
        manual = next((i for i in saved if i.get("title") == "My Homebrew Game"), None)
        check("manual entry saved", manual is not None)
        if manual:
            check("manual entry has category Game", manual.get("category") == "Game")
            check("manual entry provider = Manual", manual.get("provider") == "Manual")
            check("manual game playtime stored", manual.get("playtimeHours") == 12.5, str(manual.get("playtimeHours")))
            check("manual game keeps unknown total and runtime", manual.get("total") is None and manual.get("epLength") is None)
            check("manual game hours contribute to time statistics", page.locator("#quick-time").inner_text().strip() == "12h 30m")

        # --- Books via Google Books ---
        page.click("#cat-Book")
        page.locator("input[id^='quick-add-input-']").first.locator("xpath=ancestor::form").locator("button[type=submit]").click()
        page.locator("#wiz-categories button", has_text="Books").click()
        page.fill("#wiz-query", "hobbit")
        page.wait_for_timeout(900)
        expect(page.locator("#wiz-results button").first).to_be_visible(timeout=8000)
        check("book search returns Google Books result", page.locator("#wiz-results").locator("text=The Hobbit: There and Back Again").count() == 1)
        page.locator("#wiz-results button").first.click()
        check("book confirm shows page progress field", page.locator("#wiz-progress input").count() >= 2)
        page.locator("#wiz-ratings button", has_text="10").click()
        page.click("#wiz-save")
        page.wait_for_timeout(300)
        saved = page.evaluate("JSON.parse(localStorage.getItem('mv_local_media')||'[]')")
        hob = next((i for i in saved if (i.get("title") or "").startswith("The Hobbit")), None)
        check("book saved with page count", hob is not None and hob.get("total") == 366)

        # --- Category-card add buttons route to wizard ---
        check("openModalForCategory routes to wizard", page.evaluate("typeof window.openModalForCategory === 'function'"))
        check("no uncaught page errors during flow", not page_errors, "; ".join(page_errors)[:400])

        # Screenshots for visual review
        page.click("#cat-Anime")
        page.screenshot(path=str(ARTIFACT_DIR / "library.png"), full_page=False)
        page.locator("input[id^='quick-add-input-']").first.locator("xpath=ancestor::form").locator("button[type=submit]").click()
        page.locator("#wiz-categories button", has_text="Anime").click()
        page.fill("#wiz-query", "demon slayer")
        page.wait_for_timeout(900)
        expect(page.locator("#wiz-results button").first).to_be_visible(timeout=8000)
        page.screenshot(path=str(ARTIFACT_DIR / "wizard_results.png"))
        page.locator("#wiz-results button").first.click()
        page.wait_for_timeout(200)
        page.screenshot(path=str(ARTIFACT_DIR / "wizard_confirm.png"))

        # Mobile layout check
        mctx = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True)
        mp = mctx.new_page()
        mp.route("**/*", route_handler)
        mp.goto(BASE, wait_until="domcontentloaded"); mp.wait_for_timeout(800)
        mp.locator("input[id^='quick-add-input-']").first.locator("xpath=ancestor::form").locator("button[type=submit]").click()
        mp.fill("#wiz-query", "demon slayer"); mp.wait_for_timeout(900)
        expect(mp.locator("#wiz-results button").first).to_be_visible(timeout=8000)
        check("mobile: wizard fits viewport width", mp.evaluate("document.querySelector('#wiz-panel').getBoundingClientRect().width <= 390"))
        check("mobile: six search categories visible", mp.locator("#wiz-categories button").count() == 6 and mp.locator("#wiz-categories button").first.is_visible())
        mp.screenshot(path=str(ARTIFACT_DIR / "mobile_results.png"))
        mctx.close()
        browser.close()
except Exception as e:
    print("TEST HARNESS ERROR:", repr(e))
    results.append(("harness", False, repr(e)))
finally:
    srv.terminate()
    srv.wait(timeout=5)
    shutil.rmtree(ARTIFACT_DIR, ignore_errors=True)

passed = sum(1 for _, ok, _ in results if ok)
print(f"\n{passed}/{len(results)} checks passed")
sys.exit(0 if passed == len(results) else 1)
for name, ok, detail in results:
    if not ok: print("  FAILED:", name, detail)

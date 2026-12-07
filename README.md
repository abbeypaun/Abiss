# Abiss

A personal media tracker for anime, manga, light novels, TV shows, books and games, with provider-verified series grouping.

## Quick start

```bash
cp .env.example .env        # then fill in the values you have
npm start                   # or: node server/index.js
```

Open http://localhost:3000. The server serves the app and the API from the same origin.

No `npm install` is needed. The backend uses only built-in Node modules (Node 18 or newer).

## What works without any keys

| Category | Provider | Key needed? |
|---|---|---|---|
| Anime | AniList (GraphQL) | No |
| Manga | AniList (GraphQL) | No |
| Light Novels | AniList (MANGA, NOVEL format) | No |
| TV Shows | TMDB, TVMaze | Only for TMDB |
| Books | Google Books, Open Library | No (optional key for higher quota) |
| Games | IGDB (via Twitch) | Yes: Twitch Client ID and Secret |

If TMDB is not configured, TV search uses TVMaze and the response says so.
If IGDB is not configured, game search shows a clear "not configured" message. No fake results are shown.

## Getting the credentials

**TMDB (TV Shows):** create an account at themoviedb.org, open Settings, then API. Copy the **API Read Access Token** (v4) into `TMDB_READ_ACCESS_TOKEN`. The v3 API key also works in `TMDB_API_KEY`.

**IGDB (Games):** IGDB uses Twitch login. Go to https://dev.twitch.tv/console/apps, register an application, and copy the **Client ID** and generate a **Client Secret**. Put them in `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET`. The secret stays on the server and is never sent to the browser.

Check which providers are configured at http://localhost:3000/api/health.

## API endpoints

```
GET /api/anime/search?q=Demon%20Slayer
GET /api/anime/search?q=Demon%20Slayer&type=MANGA&excludeNovel=true
GET /api/anime/search?q=Frieren&type=MANGA&format=NOVEL
GET /api/anime/relationships?provider=anilist&type=ANIME&id=...
GET /api/tv/search?q=Breaking%20Bad
GET /api/books/search?q=The%20Hobbit
GET /api/games/search?q=Elden%20Ring
```

Search success: `{ "ok": true, "category", "query", "provider", "results": [...], "warnings": [...] }`
Failure: `{ "ok": false, "error": { "code", "message", "provider" } }`, with HTTP 400, 404, 502, 503 or 504.

Selected TV and game results can request refreshed progress metadata:

```
GET /api/details?category=tv&provider=TMDB&id=1396
GET /api/details?category=games&provider=IGDB&id=119133
```

The details endpoint returns category-specific `total` and `epLength` values; IGDB additionally returns `playtimeHours` from its time-to-beat data.

## Using the Add Media wizard

1. Use a list's **Add** row to open the wizard.
2. Pick Anime, Manga, Light Novel, TV Shows, Books or Games.
3. Type a title. Results appear after a short pause.
4. Click the correct version. Series and movies are listed separately.
5. Set your rating (required), progress and notes.
6. Click **Add to Library**. Duplicates are blocked.

Anime, Manga and Light Novel search share AniList, with Manga excluding NOVEL format and Light Novel selecting it. Search type does not change the selected destination category or list. Can't find it? Use **Add manually**. Manual entry works with no internet connection.

Every list's Add row opens this same wizard. The destination list stays fixed if you switch search categories, and each saved row keeps its own category-specific progress units. Your rating and the external score are stored separately.

## Your data

Every list can hold its own record for the same provider title. The primary library still uses `mv_local_media`, and custom lists and wishlists use their existing local stores. A series uses scoped record references (`scope`, `containerId`, `itemId`). Renaming a list leaves its identity and memberships intact.

## Series grouping

AniList supplies search, titles, covers, descriptions, counts and Item Status. With Shikimori enabled, selecting an anime verifies its AniList MAL ID against Shikimori's returned `malId`. A shared Shikimori anime franchise key can group seasons, movies, specials, remakes and alternate adaptations within the selected destination. Each saved item retains its own identity and each Series retains its internal group ID. Multiple matching parents require a choice. Add independently and manual detach preserve that choice for future additions.

The backend checks up to 25 exact IDs per identity batch. Older records with a typed AniList anime ID can acquire a verified MAL mapping. The wizard checks AniList relationships after selection when the destination has relevant saved identities. Direct or bounded indirect evidence prioritizes legacy entries in that batch. A verified shared Shikimori key can still authorize a single target during a relationship outage. A verified key conflict blocks attachment, and multiple eligible anchors require a choice.

**Add without grouping** saves this addition and allows later additions to match it. **Add independently** records a lasting separation preference. The browser uses its existing Web Lock and operation journal for local Series writes. See the [verification results and Firebase-to-Supabase migration boundary](GROUPING-VERIFICATION.md).

Shikimori is opt-in while application registration is pending. For permanent operation, register ABISS when the account is eligible, set `SHIKIMORI_USER_AGENT` to the registered application name and set `SHIKIMORI_ENABLED=true`. Public metadata uses anonymous GraphQL POST requests to `SHIKIMORI_API_URL`, which defaults to `https://shikimori.io/api/graphql`. The process serializes requests, spaces starts by 800 ms and honors Retry-After and failure backoff. Run a single backend instance per rate-limit budget. [Shikimori API requirements](https://shikimori.io/api/doc) · [GraphQL reference](https://shikimori.io/api/doc/graphql)

Each series occupies one top-level position. Expanded members keep their own progress, ratings and Item Status. Completion Status uses saved progress and totals and is read-only. Verified unreleased members with zero progress are excluded from the Series completion calculation. The aggregate still reports saved progress and separates incompatible units.

Series refresh calls `GET /api/anime/franchise-inventory?malId=…`. The backend retrieves up to 12 pages of 50 entries in ID order, checks the franchise on each row, and verifies the requested root in the result. A short final page establishes provider coverage. An empty inventory, duplicate, missing root, failed page or page limit cannot establish Over.

Series Status covers the provider's anime franchise, which can include independent storylines. Commercials, promotional videos and music are excluded. Releasing or announced TV anime counts directly. Movies, OVA, ONA, specials and unknown formats can establish Ongoing through a verified prequel or sequel relationship to another non-promotional anime in the inventory. Unclassified active productions leave the check inconclusive. A complete inventory with every applicable production released supports Over. A verified positive can establish Ongoing on a partial inventory. Up to two direct AniList checks supplement terminal or inconclusive Shikimori evidence, including sequels without a MAL ID. Applicable AniList continuation proof takes precedence over an all-released inventory. Without a verified franchise key, the bounded AniList continuation check remains available. Manual Series Status takes precedence over both providers.

Abiss checks for competing saved anchors in the selected destination. When more than one matches, choose an existing anchor or add independently. This choice only places the new item. Add revalidates a grouping decision after 30 seconds or after a relevant list change.

Identity and AniList relationship transport caches last 30 seconds. Complete inventories share the backend transport cache across lists (10 minutes by default). Verified identity metadata is normally rechecked after a day. `RELEASE_EVIDENCE_HOURS` controls Series refresh eligibility (default 24, range 1–168). Last applicable verified Series Status survives reloads, temporary outages and inconclusive refreshes. The editor shows verification and refresh details. Every 12 seconds the visible page can start one refresh. An eligible on-screen Series showing Unknown in Automatic mode gets priority, including while collapsed. Other rows take turns in display order. Failed Series refreshes become eligible again after five minutes, subject to provider backoff. Timestamped Item Status retains its own existing freshness rules.

Use the cover to change or restore artwork. The series trash button offers ungrouping or deletion, with a record count before you confirm. Series-wide actions are blocked while a historical member is still linked from another list.

**Expand list** opens the full list with its own search, filters and scroll area. Its edits use the same records as the ten-item preview.

Firebase synchronization still covers the primary library. Automatic grouping is available in Local Mode. Server-confirmed snapshots are required for cloud recovery, and conflicting snapshots pause synchronization. Existing cloud writes continue to merge fields. Live Firebase recovery requires separate verification.

## Backup, restore and recovery

**Export JSON / Import JSON** keeps the legacy primary-library-only JSON array format. Older imports without series metadata preserve current grouping; invalid references or ambiguous identities are rejected before writes.

**Full Recovery Backup / Restore Recovery** uses a separate versioned format. Local-only backups are explicitly labeled. Firebase data is included only from a server-confirmed snapshot. Restores validate the app/account and all required storage keys, merge matching cloud document fields, preserve unrelated cloud documents and do not delete cloud records. Local data is written only after cloud restore succeeds. Recovery operations are blocked while an operation journal is unresolved.

Series-changing local writes use an operation journal and same-origin Web Lock coordination. Interrupted operations are reconciled on app startup. If recovery reports a conflict or a rollback failure, keep the backup and resolve the journal before retrying edits.

## Tests

```bash
npm test                    # complete Node regression suite; upstream providers are mocked
npm run test:browser         # disposable Chromium profile; set ABISS_BROWSER_PATH to a Chromium executable when needed
```

## Known limitations

- Anime, Manga and Light Novel search use AniList exclusively. Live AniList search results depend on upstream availability; missing chapter, volume, final episode counts and runtimes remain unknown.
- When Shikimori is enabled, its separately reported aired episode count supplies the displayed episode denominator only when the final anime episode total is unknown. Aired counts never change saved totals or completion; Series summaries mark them as lower bounds.
- TheTVDB was not integrated because paid/licensing and account requirements need explicit approval and subscription confirmation.
- AniList supplies displayed anime metadata. Shikimori supplies optional franchise identity and lifecycle evidence.
- The Node suite stubs upstream APIs for repeatability. `SEARCH_DIAGNOSTICS=false` disables provider timing and cache logs.
- Firebase grouping remains intentionally disabled. Live Firebase recovery and restore were not verified in this environment.
- Aired-count refresh for existing Firebase-backed anime remains subject to the existing Local Mode metadata-write guard; Firebase synchronization was not changed.
- Custom-list and wishlist entries use their existing local-only persistence and are not added to Firebase synchronization.
- Inspect a flagged progress value in its row or item editor. An inconsistent saved value stays available for correction.
- TMDB and TVMaze metadata is fetched independently, compared, and exposed with source-specific values.

## Changelog: v1.4

- **Shared list item rows:** category, custom, and wishlist entries use the same progress, duration, rating, completion/airing status, and remove controls. Existing dedicated drag handles and scope-specific reorder persistence are retained.
- **Shared add rows and item defaults:** every list uses the title input and Add button. New entries receive the common `current`, `total`, `epLength`, `rating`, `seriesStatus`, `airingStatus`, and `timeSpentMinutes` fields.
- **Legacy item migration:** older `episodesWatched`, `totalEpisodes`, `duration`, and `score` values are copied into the existing canonical fields without removing unknown or legacy properties. List summaries include entries from the selected category, custom lists, and Wishlist.

## Changelog: v1.5

- **Unified Add wizard:** category, custom, and Wishlist Add rows open the same API search and confirmation flow, preserving typed queries and the exact destination list when the search category changes.
- **Normalized provider results:** Anime, TV, book, and game results share one safe item shape. Confirm details retains the poster, metadata, rating, category-specific progress fields, and notes; removed status/date/tag controls are saved with safe defaults.
- **Category-driven units:** progress labels, row suffixes, step size, and duration defaults come from one category configuration. Mixed-category entries keep their unit labels while remaining in the selected destination list.

## Changelog: v1.6

- **Custom category units:** the category-tab plus button opens a form for a new tab's progress label, duration label, and default duration. Names remain in `mv_user_categories`; per-category settings are stored in `mv_user_category_configs`. Existing tabs without settings use the shared fallback configuration.
- **No automatic cover wallpaper:** list cards use their normal themed surface by default and no longer follow the first item's artwork. “Use current cover” saves a static snapshot; custom colors and uploaded images remain available.

## Changelog: v1.3

- **Universal list cards:** category, custom, and wishlist lists share the compact header, status filters, add section, count footer, and dedicated reorder handles. Custom and wishlist order is persisted locally.
- **Image-adaptive list colors:** uploaded background images are sampled in a small canvas and produce separate light/dark palettes for each list. The palette is cached with that list's background preference; image sampling failures keep the existing list colors.
- **Theme responsiveness:** switching themes updates CSS tokens without rebuilding Lucide icons or applying a transition rule to every descendant. Additional themes can be registered with `registerAppTheme(name, { colorScheme, tokens })`.

## Changelog: v1.2

- **Add entry point:** the top "Add Media" button is removed. Each list's **Add** button (manual row) opens the same Add Media wizard, pre-filled with the typed title.
- **Manual row:** only the title input and Add remain. Rating and status controls stay on every existing item.
- **Cover images:** each item row shows a small cover from the API (placeholder when none is available).
- **List background:** one palette button next to each list title opens a panel with the themed default, a snapshot of the current first cover, a custom color (swatches, color picker, or HEX), or a custom image with a blur slider. The default does not use item artwork; the snapshot does not change as the list changes. The blur only affects the background layer. Settings are saved per list.
- **Time tracking:** the Total Time card shows the selected category only.
  - Anime and TV: watched episodes × minutes per episode (both editable in each row).
  - Books and Games: hours and minutes you enter. Nothing is estimated from pages.
  - Previously books were counted as pages × 2 minutes. That estimate is removed, so existing book totals will drop.

### Known limits (v1.2)

- The spec's Movie category does not exist in the app yet, so movie time tracking is not implemented.
- The v1.2 note about extra rating/status controls on custom-list and Wishlist add rows was superseded in v1.4; all list add rows now share the title-only form.
- List background settings are stored only in this browser (not synced to Firebase). Custom images are resized to 1600 px JPEG and stored in localStorage, so many large images can hit the browser storage limit.

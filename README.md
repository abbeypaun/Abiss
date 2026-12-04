# Abiss

A personal media tracker for anime, manga, light novels, TV shows, books and games, with provider-verified franchise grouping.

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

Primary library entries stay in `mv_local_media`; custom lists and wishlists retain their existing separate local stores. A franchise parent keeps the original entry ID and storage placement. Children retain their IDs and placements, and point to a parent using a scoped reference (`scope`, `containerId`, `itemId`). Categories and custom lists are placements; each item separately stores its media type and progress unit. Child relationships never move items between lists.

## Franchise grouping

AniList is the only provider adapter currently used for automatic relationship resolution. The app allows automatic grouping only for explicitly allowlisted, directional AniList continuation and adaptation relationship types. It uses provider identities and relationship evidence; title similarity and shared-universe membership are not sufficient. Incomplete, conflicting or unsupported paths stay separate or require user confirmation. Adding a child never adds other discovered entries to the library.

The parent occupies the top-level list position. Related children expand below it and remain independently editable, rated and stored in their original category/list. Searching a child's original category can show a context row pointing to its franchise parent. Episode, chapter, volume and other progress units stay in separate buckets; unknown totals remain unknown. Child ratings and the franchise-level rating are independent. Legacy personal statuses remain as stored; only canonical **In Progress** and **Completed** values take part in franchise personal-status calculations. Official franchise status (Ongoing, Upcoming, Over, Unknown) is separate and can be overridden manually.

Firebase synchronization continues to cover only the existing primary library. Automatic grouping is disabled for Firebase-backed libraries until group mutations can be safely synchronized as a unit. Custom-list and wishlist grouping is local-only, consistent with their existing sync behavior. Server-confirmed snapshots are required for cloud recovery; conflicts pause synchronization rather than replacing local edits. Matching cloud document writes merge fields and keep unrelated fields/documents. Cloud restore and live account behavior have not been verified against a Firebase emulator or a production account.

## Backup, restore and recovery

**Export JSON / Import JSON** keeps the legacy primary-library-only JSON array format. Older imports without franchise metadata preserve current grouping; invalid references or ambiguous identities are rejected before writes.

**Full Recovery Backup / Restore Recovery** uses a separate versioned format. Local-only backups are explicitly labeled. Firebase data is included only from a server-confirmed snapshot. Restores validate the app/account and all required storage keys, merge matching cloud document fields, preserve unrelated cloud documents and do not delete cloud records. Local data is written only after cloud restore succeeds. Recovery operations are blocked while an operation journal is unresolved.

Franchise-changing local writes use an operation journal and same-origin Web Lock coordination. Interrupted operations are reconciled on app startup. If recovery reports a conflict or a rollback failure, keep the backup and resolve the journal before retrying edits.

## Tests

```bash
npm test                    # complete Node regression suite; upstream providers are mocked
python tests/browser_v3.py   # disposable Chromium regression flow; needs Python, Playwright and Chromium
```

## Known limitations

- Anime, Manga and Light Novel search use AniList exclusively. Live AniList search results depend on upstream availability; missing chapter, volume, episode counts and runtimes remain unknown.
- TheTVDB was not integrated because paid/licensing and account requirements need explicit approval and subscription confirmation.
- Kitsu was not integrated; AniList is the sole anime metadata provider.
- The Node suite stubs upstream APIs for repeatability. `SEARCH_DIAGNOSTICS=false` disables provider/cache timing logs. Browser testing requires Python with `playwright` installed and an available Chromium build; the current environment lacks Python, so the checked-in Python browser script could not be run here.
- Firebase grouping remains intentionally disabled. Live Firebase recovery and restore were not verified in this environment.
- Custom-list and wishlist entries use their existing local-only persistence and are not added to Firebase synchronization.
- Legacy personal status strings are preserved and are not automatically converted; legacy-only entries do not participate in canonical franchise personal-status calculations until a user chooses In Progress or Completed.
- The old Edit modal and the other dashboard features are unchanged in this pass.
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

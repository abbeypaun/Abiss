# Hybrid grouping verification and Supabase migration readiness

7 December 2026 · Local Mode · `main` at `1f729b6` plus the owner's existing working changes

**Ready for manual owner verification.** The reproduced mixed-list failure is fixed. With public provider responses, the Add wizard saved Darker than Black as one Series with four distinct media records and 42 episodes. Series Status and the four Item Status controls showed Over. The same records survived a browser and backend restart and a full local backup restore. The history of the owner's previously separated records remains unknown.

The subsequent [final stabilization results](#final-grouping-and-metadata-stabilization) cover the exact One Piece and Stampede pair, episode counts and automatic refresh of a collapsed Bleach Series.

## Baseline and reproduction

The starting tree contained 27 modified tracked files and five untracked files. The index was empty. A recoverable source copy was made before edits. On resumption, source hashes and test logs were compared with the checkpoint and the tested copy. Tests ran from a separate source directory with an allowlisted process environment, disposable browser profiles and synthetic libraries.

The initial suites matched the previously reported **171 Node tests and 11 browser scenarios**. Those suites included a two-member hybrid example. They did not expose what happened when an unrelated unresolved entry shared the destination.

| Disposable library | Starting behavior | Final behavior |
|---|---|---|
| Empty list | Both Darker than Black and BLUE LOCK grouped. | Both still group. The first addition needs no relationship request. |
| One unrelated unresolved anime, reverse order | Darker than Black produced four standalone records when the wizard's main save action was used. Three acquired a separation flag. BLUE LOCK also split. | Each franchise forms one Series. |
| Related legacy anchor behind 28 unresolved records | AniList could attach the selection, but the batch missed the legacy anchor and left its Shikimori identity empty. | The related anchor receives its exact mapping and becomes the parent. |
| Verified Naruto in the same list as a related legacy anchor | The selected addition grouped with the legacy anchor. | Both franchises retain that behavior. Naruto stays standalone. |
| Deliberately independent anchor | Subsequent additions skipped it. | Existing flags are respected. |
| Two separate eligible anchors | An explicit target was required. | The wizard still offers both. In the BLUE LOCK Episode Nagi test, choosing Season 2 attached only the movie. |

### Confirmed causes and fixes

Line references in the first column identify the pre-edit source checkpoint. The last column identifies the implementation in the final tree.

| Starting point | Failure and correction | Current source |
|---|---|---|
| `franchise-resolver.mjs:374`, `abiss.html:8420–8422` | One unresolved record made a verified match incomplete. That non-null result also bypassed AniList. The wizard now obtains secondary evidence for relevant destinations and reconciles actual eligible anchors. | `abiss.html:8400`, `franchise-resolver.mjs:351,394` |
| `abiss.html:3364,8396` | The first 25 records consumed the enrichment budget. The selected anime also needed a MAL ID to enter this code path. Typed AniList-only selections now qualify. The selected entry goes first, graph-related records receive priority, and remaining batch slots rotate within the destination. Fresh identities are reused. | `abiss.html:3376,8467` |
| `abiss.html:9049` | The outage action and deliberate separation wrote the same flag. **Add without grouping** leaves the saved entry eligible for later matches. **Add independently**, manual detach and explicit Series ungroup retain their lasting meaning. | `abiss.html:8363,9096`, `franchise-commit.mjs:277,457` |
| `server/index.js:442` | An optional AniList mapping failure discarded independently usable MAL IDs in the same batch. The backend now shares concurrent mapping requests and returns verified MAL results plus a warning when only the optional mapping fails. A mapping-only failure still reports an error. | `server/index.js:427` |
| `franchise-model.mjs:790` | The validator rejected numeric legacy IDs and even a small positive difference between server and browser clocks. It now normalizes numeric IDs, permits up to 60 seconds of clock skew, and rejects malformed timestamps, keys and contradictory mappings. This was reproduced with fixtures. The live empty-list test already preserved valid string identities at baseline. | `franchise-model.mjs:790`, `franchise-commit.mjs:157` |

### How Add reaches storage and the UI

AniList search supplies the selected typed ID, MAL ID when available, release observation, title, format and counts. Search and confirm retain those fields. Selection starts verification. The backend accepts a Shikimori identity only against the returned MAL identity. The browser validates the observation, saves the selected mapping in the form and patches eligible legacy records under the local lock. [Search adapter](server/providers/anilist.js) · [Wizard](abiss.html#L8849) · [Identity validation](franchise-model.mjs#L790)

An exact shared Shikimori key identifies the primary anchor. The resolver follows a saved child to its parent, deduplicates matches to the same parent and excludes intentionally separate entries. Neither release state, episode count, personal progress nor title similarity decides membership. A direct AniList check and, when needed, a bounded path check can corroborate that anchor, find another anchor or supply the match when Shikimori has no usable key. A missing edge or provider outage leaves an otherwise valid shared key usable. [Primary and secondary resolution](franchise-resolver.mjs#L351)

Same-medium sequel, prequel, parent, side story, summary and compilation edges can establish membership. Spin-off, alternative, adaptation and source need additional confirmation such as a shared key. Character, same universe, other and unknown relations cannot authorize an automatic attachment. The adapter preserves direction and the resolver protects against cross-medium attachments. Verified contradictory keys, inconsistent typed mappings, duplicate identities and invalid hierarchies block automatic attachment. Multiple genuinely eligible anchors require an explicit choice. [Edge policy](server/providers/anilist.js#L48) · [Relationship matching](franchise-resolver.mjs#L255)

Save rechecks the selection, destination, candidate signature and 30-second decision lifetime under the Web Lock. The transaction reloads the records, checks references, group membership, provider identities, independence and duplicates, then promotes the existing record in place and inserts the child. Failed or stale writes return to review or recovery. Rendering derives the Series from the persisted parent and children. [Save](abiss.html#L9015) · [Transaction](franchise-commit.mjs#L290) · [Series view](franchise-model.mjs#L965)

## Live provider verification

The recorded live runs used a disposable local ABISS server, public AniList and Shikimori metadata, and browser profiles created for this task. Artificial unresolved IDs were kept out of upstream identity queries. No owner data was used.

Darker than Black returned four AniList-to-MAL mappings, one Shikimori key, four released inventory members, complete coverage and an empty issues array. The browser exercised the normal search, select and save controls in forward, reverse and arbitrary order. The parent was respectively AniList 2025, 4182 or 6573. Each run retained the four unique IDs, episode counts of 25, 4, 12 and 1, individual release observations, artwork and descriptions. The UI showed zero personal episodes watched out of 42 and four finished productions. Restarting both processes preserved the group ID and references.

BLUE LOCK grouped the two seasons in both orders. The explicit two-anchor movie test kept both existing records in place. The following separate pair checks ran public search, identity and direct relationship responses through the storage-independent resolver. Every row produced one eligible target. Only Darker than Black and BLUE LOCK received the full live Add-wizard scenarios above.

| Franchise | Sample AniList IDs | Shikimori key | Eligible direct AniList match |
|---|---|---|---|
| Darker than Black | 2025, 7338 | `darker_than_black` | No |
| BLUE LOCK | 137822, 163146 | `blue_lock` | Yes |
| Frieren | 154587, 209939 | `frieren` | No |
| DAN DA DAN | 171018, 185660 | `dandadan` | Yes |
| Demon Slayer | 101922, 142329 | `demon_slayer` | No |
| No Game No Life | 19815, 21875 | `no_game_no_life` | Yes |
| Berserk | 33, 21560 | `berserk` | No |
| Naruto | 20, 10075 | `naruto` | No |
| One Piece | 21, 171630 | `one_piece` | No |
| Fate/stay night | 356, 6922 | `fate` | No |

## Request counts and latency

The same 17 selections were traced before and after the change. Counts are browser requests to local ABISS grouping endpoints. Timing starts at result selection and ends when the wizard displays its decision. Search, separate Series Status refreshes and save time are excluded. The backend can satisfy direct and path requests from the same cached AniList nodes.

| Measure | Baseline | Final |
|---|---:|---:|
| Identity batches | 17 | 17 |
| Direct relationship requests | 4 | 13 |
| Path requests | 4 | 10 |
| Total grouping requests | 25 | 40 |
| Median selection-to-decision latency | 74 ms | 87 ms |
| Slowest observed selection | 610 ms | 616 ms |

Secondary verification cost 15 additional local requests across the 17 selections. For four sequential additions to an empty Darker than Black list, the count rose from four to eight. For the two BLUE LOCK seasons it rose from two to three. Cache warmth, live network timing and browser scheduling affect these samples. Upstream request totals across the entire run were not instrumented separately.

The keystroke regression observed zero grouping calls before selection. Identity batches stay capped at 25. Direct resolution budgets one node request. Indirect resolution retains its four-level, eight-request and 12-second traversal budgets. Selection changes discard obsolete responses. Existing transport cache durations, retry handling and refresh intervals are retained.

## Regression, recovery and data preservation

| Suite or check | Final result |
|---|---|
| Complete Node suite | 176 passed, zero failed or skipped |
| Current disposable Chromium suite | 14 passing scenarios, including all 11 baseline scenarios |
| Older Add-wizard browser suite | 46/46 checks |
| Older presentation and settings browser suite | 34/34 checks |
| Offline restart and backup round trip | Reopened the live-tested synthetic library, restored full recovery JSON to a second browser origin, and compared every captured app store byte for byte. The restored Series rendered Over and 42 episodes. The legacy primary-library array also round-tripped with deep equality. |
| Git whitespace check | `git diff --check` passed |

Deterministic tests cover missing keys and MAL IDs, absent edges, indirect grouping, outages and recovery, conflicting providers, multiple anchors, candidate expiry, concurrent changes, duplicate prevention, destination isolation, journal rollback and interrupted recovery. They also cover manual overrides, promotional exclusions, continuation evidence, metadata refresh eligibility, per-item ratings and progress, and preservation of unrelated list and display settings. Each newly added production remains an individual media record. Series lifecycle can use the provider inventory while personal totals use saved members only.

Node tests bypass project environment-file loading. Browser test servers start with a restricted environment. The two older runners used Python Playwright in a temporary environment outside the repository. Project dependency manifests received no changes from this task.

## Firebase-to-Supabase migration boundary

| Area | Existing implementation | Requirement for the future migration |
|---|---|---|
| Grouping and Series calculations | `animeLookup`, `animeFranchiseIdentity`, `resolveRelationshipGraph`, `matchRelationshipCandidates`, `matchAnimeFranchise`, `reconcileAnimeMatches` and the Series derivation functions take records, graphs, containers and eligibility predicates. | Reuse these functions with the user's destination-scoped records. Preserve provider namespaces, typed mappings, evidence and observation times. |
| Local persistence and Guest Mode | `saveLocalMedia`, `saveCustomLists`, `saveWishlistStore`, `saveAnimeIdentities`, `commitLocalFranchiseAdd` and `persistSeriesVerification` are the affected write entry points. Same-origin Web Locks serialize cooperating tabs. The journal stores expected before/after state and supports recovery or an explicit conflict. | Keep these local guarantees for guests. Browser locks cannot coordinate devices. |
| Authentication and ownership | Browser Firebase SDK imports, initialization, anonymous/custom-token sign-in and `onAuthStateChanged` establish the current UID. Firestore media paths include app and user IDs. | Replace identity and session handling with Supabase Auth. Enforce authenticated ownership and destination access in PostgreSQL for reads, inserts, updates and deletes. User-provided IDs are insufficient authorization. |
| Cloud writes, snapshots and safety guards | Firestore `setDoc` merge writes, deletion, and `onSnapshot` cover primary-library media. Snapshot generation, account identity, server confirmation, pending writes, journal state and cache replacement checks protect local data. Custom lists and Wishlist use their own local stores. `canWriteLocalSeries` and the Add/restore guards keep automatic Firebase grouping unavailable. | Replace snapshot and write authorization together with their protections. Provide server-confirmed versions, handle offline or stale clients, and preserve unrelated fields. Enable cloud grouping only once the destination can commit it atomically. |
| Atomicity across devices | A local promotion keeps the anchor item ID, assigns or reuses its group ID and attaches a child by scoped reference. | Perform parent promotion and child attachment in one database transaction. Enforce same owner and destination, parent validity and per-destination typed uniqueness. Revalidate record versions, keys and separation decisions while holding database locks or using equivalent conflict detection. A retried operation must not insert a second child. |
| IDs, uploads and backup compatibility | References carry scope, container ID and item ID. Group IDs are separate from provider keys. Backups preserve ordering, lists, Wishlist, progress, ratings, notes, artwork, Tier Lists, themes, overrides and unknown fields. Full recovery v2 also understands Firestore document IDs and server-confirmed snapshots. | Preserve stable identifiers and list ownership across devices. Migrate uploaded assets to owner-scoped Supabase Storage with controlled access. Continue reading legacy primary arrays and full recovery backups. Replace Firestore-specific export/restore code while preserving account checks, unrelated cloud records and recovery on partial failure. |

Relevant entry points include the local lock at `abiss.html:2910`, three list stores at `abiss.html:2960,4528,4555`, Firebase initialization and listeners around `abiss.html:7959`, and the journal transaction and startup recovery at `franchise-commit.mjs:193,513`. [Recovery implementation](recovery-backup.mjs) · [Legacy imports](legacy-import.mjs) · [Supabase row-level security](https://supabase.com/docs/guides/database/postgres/row-level-security) · [Supabase Storage access policies](https://supabase.com/docs/guides/storage/security/access-control)

## Files and checkpoint decision

Relative to the pre-task source checkpoint, the application changes are in `abiss.html`, `franchise-model.mjs`, `franchise-resolver.mjs`, `franchise-commit.mjs`, `server/providers/anilist.js`, `server/index.js` and `server/config.js`. Regression changes are in `hybrid-franchise.test.mjs`, `franchise-commit.test.mjs`, `franchise-resolver.test.mjs`, `tests/browser_grouping.cjs`, `tests/browser_hybrid.cjs`, `tests/browser_phase6.cjs`, `tests/browser.test.py` and `tests/browser_v3.py`. Documentation changes are in the README and this report.

The implementation and tested source are ready for a scoped checkpoint after owner review. The branch and index retain their original state. The working tree also contains substantial pre-existing work, including a modified environment example and an untracked file named `-files .env`. Their contents were outside the review. Select files deliberately before any future publication.

Historical separation flags retain their original values. Existing groups require an explicit operation to change membership. Bounded verification can leave a relationship unresolved during a provider outage or when the budget is exhausted. Production Firebase, Supabase, multi-device cloud concurrency and the owner's personal library were outside this verification.

## Final grouping and metadata stabilization

7 December 2026 · Local Mode · disposable Chromium profiles and synthetic libraries

**One Piece and Stampede formed one Series in all four live Add-wizard cases before and after the scheduler change.** The TV show's final episode count is unknown at both providers. **Bleach had a reproducible refresh delay.** Three earlier rows could consume three turns without starting a request. Prioritizing eligible unresolved Series moved the first check from the fourth turn to the first.

### Exact productions and episode counts

| Production | AniList ID and MAL mapping | Shikimori ID and franchise | Final episode total | Public release information |
|---|---|---|---|---|
| One Piece, TV | `21 → 21`, ANIME, TV, RELEASING | `21`, MAL `21`, `one_piece`, ongoing | AniList `episodes: null`. Shikimori `episodes: 0` means unspecified. | Shikimori reported 1,180 episodes aired. AniList's last past schedule entry was episode 1,180 and its next numbered episode was 1,181. |
| One Piece: Stampede, film | `105143 → 38234`, ANIME, MOVIE, FINISHED | `38234`, MAL `38234`, `one_piece`, released | Both providers reported 1. | Shikimori reported 1 aired. AniList supplied no next episode. |

These are public GraphQL observations from the verification date. The wizard displayed an empty TV total and a film total of 1. Storage held `null` and `1`. Both personal watched counts started at 0. The Series rendered **0 ep · total unknown (1 known)** and **In Progress** in both insertion orders. The known unit belongs to the film. Released episodes and the user's watched count cannot establish the final TV total. Episode mapping, progress aggregation and completion semantics required no change. [AniList TV](https://anilist.co/anime/21/) · [AniList film](https://anilist.co/anime/105143/) · [AniList mapping](server/providers/anilist.js#L145) · [Shikimori normalization](server/providers/shikimori.js#L57) · [Wizard normalization](abiss.html#L8104) · [Total field](abiss.html#L8957) · [Save](abiss.html#L9093) · [Series progress rendering](abiss.html#L3433)

### Live Add wizard and request measurements

Each run selected the exact public search result in the Anime destination and used the wizard's primary save action. The first addition kept its item ID and became the parent when the second attached. Reload showed one Series, two distinct production IDs, one shared group ID and a child reference to that parent in the primary library. Naruto retained its independent row, rating, watched count and review in both mixed cases.

| Destination and order | Parent after reload | Grouping API calls, first / second Add | Selection to decision before, ms | Selection to decision after, ms |
|---|---|---|---|---|
| Empty, TV then film | TV | 1 / 2 | 395 / 333 | 395 / 356 |
| Empty, film then TV | Film | 1 / 2 | 52 / 246 | 48 / 250 |
| With Naruto, TV then film | TV | 3 / 3 | 1,016 / 219 | 1,134 / 213 |
| With Naruto, film then TV | Film | 3 / 3 | 77 / 42 | 74 / 41 |

The browser made **18 grouping requests per four-case run** after search selection. These comprised eight batched identity calls, six direct relationship calls and four bounded path checks. The graph responses recorded 10 upstream AniList fetches and 28 node-cache hits per run. Counts exclude search typing, fixture setup and Series Status. The slowest mixed decision took 118 ms longer in the final sample. Each cell is one observation with live network and cache effects. The request counts and search budgets were identical.

The saved MAL and AniList IDs validated against the returned Shikimori identity. AniList independently supplied an automatic `SIDE_STORY` edge from TV to film and `PARENT` from film to TV. In the mixed tests, the bounded search toward Naruto reached its limit. The first Add offered **Add without grouping**, which left it eligible. On the second Add the shared key and direct edge agreed on one destination anchor. The wizard rechecks its scoped candidate signature before save, and the locked commit validates the latest duplicate, destination, membership and separation state before writing the parent and child. No grouping or transaction change was justified. [Saved identity validation](franchise-model.mjs#L790) · [Candidate scope and signature](abiss.html#L8322) · [Identity batch and reconciliation](abiss.html#L8419) · [Conflict handling](franchise-resolver.mjs#L394) · [Save-time revalidation](abiss.html#L9058) · [Locked transaction](franchise-commit.mjs#L290)

An additional live control deliberately chose **Add independently** for the TV production with Naruto present. After reload, adding Stampede left all three records separate even though both One Piece records had the verified key. The TV record and its explicit flag survived unchanged. This demonstrates one legitimate route to the owner's observed display. The original cause in the owner's library remains undetermined.

### Automatic Series Status

Before the fix, the visible-page scheduler selected a single row by position before testing eligibility. With three manual rows ahead of collapsed Bleach, the first three turns left it Unknown. The fourth turn, at 48 simulated seconds, fetched the evidence and rendered Over without expansion. Expanding also invokes the existing refresh function immediately, explaining why a click could appear necessary. Visibility detection, evidence persistence and rendering all worked once the request ran. [Scheduler](abiss.html#L5451) · [Expansion handler](abiss.html#L3607)

The existing 12-second timer now considers visible Series whose automatic display is Unknown first. It skips ineligible candidates and can start one refresh per turn. The ordinary row rotation continues when no priority Series starts. The row marker comes from the same status used for display and stays in the DOM. A Series with no supported provider identity cannot consume the priority turn. Existing visibility, local-write, in-flight, freshness, retry, override, provider backoff and save-time signature checks still govern the request. Applicable saved evidence renders on startup. [Eligibility](abiss.html#L3527) · [Candidate selection](abiss.html#L5462) · [Rendered status](abiss.html#L6111) · [Row marker](abiss.html#L6191) · [Evidence write guard](abiss.html#L3478)

On the updated code, collapsed Bleach (MAL 269 and 1686) changed from Unknown to Over on the **first** 12-second turn. An independent real-clock run measured **12.609 seconds** from the initial rendered fixture with no interaction. Shikimori returned a complete inventory of 24 released productions, of which 17 counted toward lifecycle status. Two direct AniList anchor checks found no overriding continuation. Both baseline and final refreshes used **one inventory plus two direct graph calls**. The next 36 simulated seconds added zero calls. A fresh offline restart rendered Over immediately with zero metadata requests.

Separate deterministic browser controls verified a saved manual Unknown override with zero requests, an initially expanded automatic Series refreshing, and expired Over evidence surviving an unavailable inventory. The cooldown produced zero calls at two minutes. After the five-minute retry window, a recovered inventory reporting an ongoing production updated the collapsed display to Ongoing in one request. The regression suite also covered hidden pages, one in-flight refresh, conflicting announcements and a group edited during an outstanding request. [Regression](tests/browser_hybrid.cjs#L151) · [Freshness and retry](abiss.html#L3491)

### Regression, restart and checkpoint

| Check | Inherited baseline | Final result |
|---|---|---|
| Complete Node suite | 176 passed | 176 passed, 0 failed or skipped |
| Current Chromium suite | 14 scenario groups passed | 15 passed, including first-turn collapsed refresh |
| Legacy Add wizard | 46/46 | 46/46 |
| Legacy presentation and settings | 34/34 | 34/34 |
| Restart, recovery backup and legacy import | Passed for the previous grouping task | Passed separately for live One Piece and Bleach fixtures |

The new first-turn assertion timed out against the original scheduler and passed on the updated code. The complete suites retained coverage of existing franchise grouping, conflicts and competing anchors, journal recovery, duplicate and concurrent Add protection, independently scoped lists, intentional separation and provider outages.

For each live fixture the browser and backend were stopped and reopened on the same origin and disposable profile with provider access blocked. The rendered Series, member references and episode/status data survived. Full local recovery into a second origin restored identical application stores. The legacy primary-library array also round-tripped exactly. No schema, stored preference, historical separation decision or backup format needed conversion. [Recovery](recovery-backup.mjs) · [Legacy import](legacy-import.mjs)

The recoverable pre-edit source copy contains 39 files in the local temporary directory `abiss-stabilize-PyINRj/baseline`. Environment files were excluded before copying. The stabilization diff is confined to `abiss.html`, `tests/browser_hybrid.cjs`, `README.md` and this report. Final source comparison and `git diff --check` passed. The index is empty. The tested working tree is ready for manual owner verification and a scoped GitHub checkpoint. Staging and publication remain with the owner.

Provider schedules and franchise inventories can change. Unsupported, intentionally separate or ambiguous historical records still require an explicit decision. The owner's library and production cloud services were outside all runs. The [Firebase dependency and Supabase migration review](#firebase-to-supabase-migration-boundary) continues to apply to the next milestone.

# Align-X3 — milestone 1 (read-only prototype)
 
## Repository findings
 
- Align is a Vite/React/TypeScript application, with Supabase user-scoped RLS and Vercel hosting. The web app reads goals, habits, domains, and an RLS-safe stale task view. Existing Today scheduling and habit completion rules were concentrated in App.tsx; the shared todayModel.ts now serves both web Today and the device projection.
- Flowe upstream (main tree 5a06f9db050829b7eb65fdfe0061bc9d1e6974e2) has a native declarative AppScene renderer. Its SD path is /apps/<name>/app.json plus data.json; both are limited to 8 KiB. It supports drawing operations, page/cursor buttons and local data binding. AppsManager receives app.install and app.data from BLE; the renderer's card action only emits a serial message. There is no HTTP request action or standalone background sync. Flowe's existing Today scene is a different companion calendar view; do not replace it.
- X3 logical portrait display is 528x792 (44px reserved for the soft keys). The sample is a separate Align Today custom app, with four items per page and Back/Previous/Next controls. No toggle or write action. The native fonts have limited Unicode support and wrap long titles; full titles remain available in the JSON API.
- Existing Flowe Wi-Fi credentials and radio lifecycle are managed by WifiCreds, WifiScene and FileTransferScene; Wi-Fi is intended for transfer sessions rather than arbitrary app fetching. The ESP32-C3 has bounded memory, no PSRAM. Wi-Fi + TLS on-glass and BLE coexistence must be measured. Do not repurpose the phone's built-in Today or disable the reader, Bluetooth or notifications.

## Architecture

```
Align Supabase (RLS; single source of truth)
         | authenticated SELECT only
Vercel preview /api/align-x3/today
         | shared Today projection, scoped device bearer over validated HTTPS
         v
X3 /apps/align-today/{app.json,data.json}
         | native JSON renderer (Back / Previous / Next)
         v
Monochrome e-ink
```

The bench API is fail-closed and explicitly refuses production. It uses a revocable, random, 32-byte device token (base64url, 43 chars; store SHA-256 server-side), a public Supabase key, and an already-authenticated owner's short-lived JWT placed exclusively in the server preview environment. No administrator or service-role key, no client-side token in the repository, no write requests. The JWT remains authorized for ordinary owner actions at Supabase, so treat it as a secret; replace this bench credential with a dedicated least-privilege read-only owner-scoped grant before durable deployment. No DB migrations or deployment settings are changed here. Do not add broad CORS or put tokens in URLs or logs.

### API contract

GET /api/align-x3/today: versioned Today JSON, dates, generatedAt, sections and stable item IDs. GET /api/align-x3/today?format=flowe&batch=1: a native data.json payload up to 8 KiB, with total row count and batch label. X-Align-Batches and X-Align-Revision headers identify batches and one content revision. For batch 2 onward, pass the same revision as a query param; if data changed the API rejects it with 409, so restart at batch 1. The full projection never drops rows for the device limit. Overdue rows are deliberately capped to the original Align three; sprint and flagged/upcoming duplicates are intentional parity with web Today. Notes, goals outside Today, reflections, and Radar are not retrieved.

The source reads are separate bounded SELECTs rather than a transactional DB snapshot; read-only bench tolerates brief change races. For write sync, this MUST be replaced by versioned transactions. The calendar timezone is fixed at America/Toronto to match the intended single-user deployment and is checked at runtime. No shared HTTP caches. Access token expiry fails closed.

## Bench steps (no modified firmware)

1. Wake X3, attach a 4-pin data cable. On Mac run `ls /dev/cu.*` and note the actual modem device; Settings > About shows installed version. The 2-pin cable is charge-only and sleep drops USB. Do not assume current firmware is upstream main.
2. Back up SD, keep the original firmware release separately; put the **synthetic demo** files from flowe/apps/align-today/ onto the SD at /apps/align-today/. No production data or credentials in the public repo.
3. On firmware with the bench serial console, open the confirmed serial port at 115200 and send `app align-today`. The fw-v0.7.3 tag contains AppScene and the serial app command; confirm the paired device actually responds before installing. The launcher may require a saved custom slot via home.layout over BLE; do not change existing slot configuration until requested. Check paging/Back, fonts, spacing, cold reopen. If the command is unavailable, use supported Flowe UI installation if available or stop and verify version.
4. Run `npm ci && npm run build && npm test` on this branch; test mock auth, unauthorized request, signed-in-owner read, and compare each Today section with the existing web screen. Do not run or seed the web application against production during the bench validation.
5. With explicit preview configuration only, put five environment variables in a secure server environment, not source control: ALIGN_X3_ENABLED=1, ALIGN_X3_TOKEN_SHA256, ALIGN_X3_OWNER_ID, ALIGN_X3_SUPABASE_URL, ALIGN_X3_SUPABASE_PUBLIC_KEY, ALIGN_X3_OWNER_ACCESS_JWT. (Six including the enable switch.) Configure the device token out of band; no copy/paste of secrets into chat. Use a short-lived owner access token for the first real-data read. Keep Vercel preview protection; test locally or through an authorized preview session. Do not weaken deployment protection just for the device.
6. Fetch an authenticated flowe batch to a private file using an approved local client, verify size and revision, and copy it to the device's SD data.json; never commit that file. If multiple batches are needed, manually load each for visual validation. This proves the display and snapshot only, not autonomous Wi-Fi sync.

## Standalone refresh (next step, firmware approval gate)

Implement an opt-in HTTP GET action reserved for this custom app, with a fixed HTTPS endpoint and certificate validation (no insecure TLS), short connection/read deadlines, token provisioned separately from SD (NVS; no logs, no hardcoded token). First profile heap with BLE and display on, then reuse existing Wi-Fi credentials and existing transfer radio suspend/restore patterns without entering FileTransferScene or disrupting other apps. Connect only on explicit refresh, shut radio down immediately on success/failure, refresh the e-ink panel only when content changes. Retain the last known good snapshot with visible time/date + stale indicator. Stage all matching-revision batches into temporary files, validate bounds and schema then atomically publish; do not use partial snapshots. No auto polling until energy measurements. Test X3 and X4 compile, then physical X3 only with permission. A fork/feature branch of Flowe is required; upstream is read-only to this account. No firmware edits/flash in this phase.

## Recovery

Before any future flash, record current firmware version, obtain matching stock Flowe X3 release image plus checksum, back up SD, and know the working 4-pin USB path. Upstream README documents SD update via valid X3 update.bin at root, Left+Power; the updater validates the image and writes the inactive OTA slot before selecting it. Settings > SD Firmware Update can also select an appropriate .bin on supported versions; USB PlatformIO X3 upload is fallback. Never use the X4 binary or erase NVS/flash for routine rollback. Verify exact installed version and recovery procedure before asking for flash approval. For the JSON-only demo, simply remove only /apps/align-today after exiting it.

## Safe two-way sync (later, separate approval)

Device sends explicit idempotent intents (complete/uncomplete or log/skip a specific expected occurrence) with item ID, occurrence date, expected revision and unique action ID. Server authenticates and applies shared recurrence/completion rule inside a transaction, rejecting stale version with conflict, never doing whole-array upserts. Existing website whole-array persistence is last-write-wins: fixing per-row concurrency there is a prerequisite. Offline cache is display-only initially; show last successful sync timestamp. No Radar, goals editing, reflection, delete/reschedule or changes to production data.

Status: source-level prototype; hardware USB / installed version / on-glass test and real authenticated read are not yet verified. No firmware flashes or production changes.

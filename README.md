# Advocate Desk — consistent hearing dates across modules

This is an incremental frontend update based on the previously delivered CourtSync package. `cases.next_hearing` remains the sole persisted current hearing date. The earlier backend function and SQL migration are included unchanged for installations that have not yet deployed them.

## If CourtSync is already installed
1. Back up your existing App.js. Replace only App.js from this package; retain screens/login.js, lib, public, .env, and all other project files.
2. Run `npx expo start --clear`. For the production PWA, export using `npx expo export --platform web` and deploy using your existing Vercel setup.
3. No new SQL, tables, dependencies, RLS changes or Edge Function deployment is required for this incremental update when CourtSync is already working.

## What's changed
- Linked case hearing dates are derived from the shared cases state in Clients, the Edit Client form, Documents, Court Orders, Fees (case-linked payment records), and document dialogs. Dashboard, case lists and Hearings continue to use the same state.
- The eCourts lookup result is explicitly distinguished from the current saved date; historical notifications retain their original message and show the current saved date separately.
- Refresh saved case data after eCourts lookups and batch sync. While the app is running, silently refresh the existing owner-scoped database records and notification list every 60 seconds, on web focus and on native app resume (skip overlapping operations). This is database polling, not extra court API calls or a realtime subscription. The existing 15-minute court checks are retained.
- Current saved date updates untouched case-edit inputs. Unsaved user-entered dates are preserved with a conflict warning and must be reconciled. The existing database compare-and-set check remains in place.
- Excel Clients sheet derives linked_case_hearings from the same fetched case rows as the Cases and Hearings sheets. Existing exports remain.
- Last successful database refresh time and case refresh failures are visible. The refresh timestamp is not a timestamp of the last official court update.

## Validation for this update
`tests/check_consistency.cjs` passed with the available TypeScript parser and Node.js. It tests JSX parsing, linked-case grouping, changed hearing sort order, missing dates, terminal status helper and static source guards. These are local smoke tests; they do not prove RLS or browser/mobile runtime behavior. The supplied backend and migration were checked byte-for-byte against the earlier CourtSync files. Live API/database testing remains necessary.

Staging acceptance: use a disposable imported CNR case with a changed date. Confirm the new date in the Cases table, Clients, Case Details, Dashboard, Hearing Calendar, Notifications, Documents and any linked Fees records; export Excel and compare. Open the same account on another device and verify refresh within the polling interval while active. Verify historical notification messages remain unchanged; verify a repeat date does not duplicate alerts. Open a case edit form, change its date on another device, and test both untouched and manually edited form behavior. Test two independent accounts for owner isolation, existing document actions, login, registration and PWA. No role-based access is reintroduced.

## If the earlier CourtSync backend is not yet installed

Based on the uploaded no-RBAC App.js and prior owner-only fetch-court-case function. Keep all other project files and RLS policies. This patch requires existing cases, court_notifications, court_snapshots and their existing owner-only access policies. Do not rerun an old RBAC migration.

### Original CourtSync installation
1. Back up the database and App.js; test in staging. Run `supabase/migrations/20261201140200_hearing_sync.sql` in Supabase SQL Editor. This replaces only the existing snapshot RPC and grants server access; no table creation or deletion. If there is an error stop and inspect the schema.
2. Copy the supplied App.js and supabase/functions/fetch-court-case/index.ts into the current project. Keep the existing login.js, PWA assets, lib and environment configuration.
3. Run `npx supabase functions deploy fetch-court-case --no-verify-jwt`. The function verifies the user's bearer token internally. Keep ECOURTS_API_KEY server-side.
4. Run `npx expo start --clear`. Login, import a valid CNR case, and use Sync Hearing Dates from eCourts. Auto checks start once cases load and run every 15 minutes while the application runs; the user can stop them for the session. This consumes provider API credits. Do not rely on it as the sole source of court dates.
5. Verify the cases.next_hearing value and Notifications. A repeat fetch of the same date does not create a hearing notification. A valid changed date and notification commit in the same transaction. Missing, malformed, historical dates and terminal cases do not overwrite the saved date; other status/order alerts remain supported. Date comparison uses IST and rejects older provider modification timestamps where both are parseable. User editing is guarded against overwriting a changed date unintentionally.

## Optional provider-side refresh
The third-party eCourtsIndia API reads a cached copy; the official website uses CAPTCHA. The default patch does not request additional paid refreshes. If you accept provider refresh charges, enable `npx supabase secrets set ECOURTS_REFRESH_TRACKED=true` after deployment. This requests a fresh read for saved non-terminal cases at most approximately daily, after checking the provider's latest refresh status; pending requests are not repeated. Parallel requests could still race at the provider; the status check is not a global billing lock. Next application poll reads the returned copy; no guarantee of immediate court publication. Disable with `npx supabase secrets set ECOURTS_REFRESH_TRACKED=false`. Review pricing and quotas. No direct scraping or CAPTCHA bypass. https://ecourtsindia.com/api/docs

## Validation
JSX and TypeScript syntax parsed using TypeScript compiler API. SQL and end-to-end testing not executed against a database. Run the supplied rollback test only in staging with a disposable tracked case. Test owner isolation with two accounts, repeated unchanged dates, invalid dates, older responses, missing dates, manual edit concurrency, status and order notifications, logout, login, documents, fees, export and PWA. Existing database RLS and provider response contract are prerequisites. No background sync when application closed, no OS push alerts. In-app persistent notifications and unread count are included. For production web rebuild `npx expo export --platform web` and deploy via existing Vercel process.

# AgroOS mobile (Android and iPhone)

Expo / React Native app. It keeps its own copy of the data in the phone (SQLite), so it opens and
works with no signal, and it exchanges changes with the server through the sync API (`docs/SYNC.md`).

## What works in this step
- Sign-in with the same account as the website (email and password).
- Parcel list and parcel page (outline drawn from stored data, trees as dots, area, crops, recent work).
- "Show my position": GPS dot on the outline, inside/outside and distance to the parcel.
- Automatic sync at start, when the app returns to the front, when the network comes back, and every
  minute; a status bar shows the last sync and how many changes wait.
- Changes made offline wait in a queue and are sent safely (no duplicates; conflicts are kept for a decision).

- Record work (type, today or yesterday, products and quantities, notes, photos) with no signal.
- Register a tree with GPS (the app warns about weak accuracy and refuses positions outside the parcel).
- Scan a tree's QR code and open it from the phone's own data; edit its notes.
- Photos wait in a queue and are sent after their activity, with retry, without duplicates.
- A screen for changes that need a decision: conflicts (keep the server's version, or send yours again)
  and refused changes or photos. Nothing is dropped silently.

- Planned tasks: list by urgency (overdue / today / this week / later), plan a job with an optional repeat
  (weekly, every 2-3 weeks, monthly, yearly) and a reminder, mark it done (optionally recording the work at the
  same time) or cancel it. Reminders are notifications scheduled on the phone, so they arrive without signal.
  Notification permission is asked only when you press "Turn on reminders".

- Stock: a read-only list of balances with low and negative markers, and the balance shown next to each product
  when you record work. Deduction happens on the server, so a retry never deducts twice. Receipts and counts
  are entered on the website.

Not yet (next steps): documents and agronomist collaboration (step 14); a map
with a street/satellite background (needs licensed map tiles and a "development build", see below).
Accounts with two-step verification cannot sign in on the phone yet.

## Run it
1. Make sure the API and database are running (see the main README).
2. `cd apps/mobile`, `npm install`.
3. Copy `.env.example` to `.env` and fill in the addresses. **Use your computer's network address,
   not `localhost`** (on the phone, localhost is the phone). The phone and computer must be on the same Wi-Fi.
4. `npx expo start`, then open it with the **Expo Go** app on your phone (scan the QR code).

Native apps do not use CORS, so nothing needs adding to `CORS_ORIGINS` for the phone.

## Checks
- `npm test` runs the sync, storage and geometry tests (49 tests, real SQLite).
- `npm run typecheck` checks the types.
- `npm run export-check` builds the Android bundle (proves every import resolves).

## Decisions to make before the stores
- App id `gr.agroos.app` (in `app.json`) is a placeholder: choose your final id before publishing.
- Apple Developer (about 99 USD a year) and Google Play (25 USD once) accounts are needed to publish.
- Map background: a native map needs `@maplibre/maplibre-react-native` and therefore an EAS "development
  build" instead of Expo Go, plus a map provider whose terms allow what you do.
- The app is separate from the pnpm workspace (it uses npm), so it does not affect the API and website builds.

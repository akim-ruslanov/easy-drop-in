# Easy Drop-In

A single calendar of drop-in sports across Vancouver community centres, backed by the City of Vancouver's ActiveNet calendar API.

## Structure

- `frontend/` — React + Tailwind static site (Vite). Week calendar grid + list view, text search, sport filter, age-group filter, open-spots filter, centre filter (text search + "near me" via geolocation or a typed location, distance sort + radius), sign-up links, a global "Add to: Google Calendar / .ics file" toggle (Google is the default), and a "Notify me" option that asks the backend to push a webhook alert the moment online registration opens. Accounts add favourites (sports/centres) and per-user notification webhooks.
- `backend/` — Node proxy for the ActiveNet API (AWS Lambda + API Gateway). Merges 7 sports calendars across all 24 centres into one feed and returns centre metadata (address + coordinates) plus per-event age group. Open-spot counts are served separately by `/spots` on demand; `/watch` manages "notify me when registration opens" subscriptions; `/auth/*` and `/profile` handle accounts, favourites and per-user webhooks.

The ActiveNet API requires a server-side session cookie and a per-session CSRF token, so the browser cannot call it directly. The backend primes a session, fetches each sports calendar, and returns one slimmed, merged list.

## Run locally

One command starts both (installs frontend deps on first run):

```bash
./dev.sh
```

- Backend  → http://localhost:8787
- Frontend → http://localhost:5173

Press Ctrl+C to stop both.

Or start them separately:

```bash
cd backend && node server.mjs     # http://localhost:8787/events
cd frontend && npm install && npm run dev   # http://localhost:5173
```

The frontend defaults to `http://localhost:8787`; override with `VITE_API_URL`.

## Run with Docker

```bash
AUTH_SECRET="$(openssl rand -hex 32)" docker compose up --build
```

Then open http://localhost:8787 (a single container serves both the built frontend and the API, with data persisted in a Docker volume mounted at `/data`).

## Deploy (Self-Hosted with Coolify + Tailscale)

This app is deployed to a self-hosted Debian server using **Coolify** and **Tailscale** (with **ngrok** supported as a fallback).

`.github/workflows/deploy.yml` runs backend tests, builds and smoke-tests the Docker image, and triggers a Coolify deploy webhook over Tailscale (requires repo secrets `COOLIFY_WEBHOOK_URL`, `COOLIFY_API_TOKEN`, and optionally `TS_OAUTH_CLIENT_ID` / `TS_OAUTH_SECRET`). Mount a persistent Docker volume at `/data` and set `AUTH_SECRET` in the container environment.

#### Registration alerts

The **Notify me** button stores watches in `${DATA_DIR:-backend/.cache}/watches.json` (mounted at `/data` in Docker) and runs an in-process scheduler in `backend/server.mjs` that fires webhook alerts automatically when online registration opens. Sign in to use it: alerts go to the webhook saved in your account preferences (falling back to the server `NOTIFY_*` defaults). In local dev, `POST /watch/run` can fire a watch immediately for testing.

#### Accounts

Email + password accounts (`/auth/signup`, `/auth/login`) use scrypt hashing and HMAC-signed session tokens; favourites and per-user webhooks are stored via `PUT /profile` in `${DATA_DIR:-backend/.cache}/users.json`. In production (`NODE_ENV=production`), `AUTH_SECRET` must be set (generate once with `openssl rand -hex 32`).

**Automated ANC sign-up is not possible with these accounts.** App accounts are separate from the City of Vancouver/ActiveNet login, and ANC's own sign-in/checkout is protected by reCAPTCHA v3, one-time codes (OTP) and payment. Nothing here stores or replays ANC credentials; the alert deep-links the user to finish the protected steps themselves.

> Looking for the legacy AWS SAM + GitHub Pages setup? See [AWS_SETUP.md](./AWS_SETUP.md).

## Notes

- Data comes from `anc.ca.apm.activecommunities.com/vancouver`; schedules are subject to change.
- ANC's calendars are not sport-homogeneous (the `Sports: Basketball` calendar also lists tennis lessons, Zumba, volleyball, etc.), so `backend/anc.mjs` classifies each event into a sport group from its title and the UI filters on that `sport` field.
- Sports calendars include both drop-in and registered programs. Prices (when present) are shown on each event.
- Centre coordinates are hardcoded in `backend/centres.mjs` (geocoded once); "near me" uses browser geolocation or a typed location (geocoded via the backend's `/geocode` endpoint, backed by OpenStreetMap Nominatim). Geolocation requires a secure context (localhost or HTTPS).
- Open spots come from the per-activity detail endpoint. Rather than fetching all ~700 upfront, the frontend asks `GET /spots?items=<id>~<date>,…` only for the events on screen; the backend caches each result for 5 minutes and fetches up to 16 at a time. The same response carries `registrationOpens` (the online registration open datetime), which drives the reminder option.
- The merged feed is cached in S3 (single object, `FEED_TTL_MS`, default 30 min) so a Lambda cold start reuses it instead of refetching every calendar. Locally it falls back to `backend/.cache/feed.json`. With one tiny object and at most one GET per cold start and one PUT per rebuild, usage stays inside the AWS free tier: S3 (5 GB, 20,000 GET, 2,000 PUT/month for 12 months) and Lambda (1M requests, 400,000 GB-s/month). Raise `FEED_TTL_MS` if PUTs ever approach the limit.
- Registration alerts store a DynamoDB item (with TTL) and an EventBridge Scheduler one-time schedule per watch — both free-tier eligible (Scheduler 14M invocations/month, DynamoDB 25 GB + 25 WCU/RCU). Times are interpreted as `America/Vancouver` and converted to UTC server-side. No ANC credentials are stored; the alert deep-links the user to ANC to complete the protected sign-up steps (reCAPTCHA/OTP/payment).

## TODO
- [ ] add a job for backend deployment
- [ ] ensure the roles/permissions are limited on aws
- [ ] add an option to add to calendar when registration opens later
- [ ] make the add to calendar open new tab in google calendar (download as a side option)
# TOYIN CENEMA — Telegram bot + Watch/Download Mini App

Node.js 20 application for Railway. The Telegram bot keeps its movie catalogue, search, trending, details and TV episode navigation. WATCH and DOWNLOAD open a compact Telegram Mini App for playback and direct download from available Curious API streams.

## Railway deployment
See `INSTALL-RAILWAY.txt`. Railway provides an HTTPS domain and automatically provisions TLS; no manual Certbot or Nginx setup is needed.

## Required Railway Variables
- `BOT_TOKEN`
- `TMDB_API_KEY`
- `CURIOUS_API_KEY`
- `CURIOUS_API_KEY_HEADER` (exact header required by Curious API; example default is `x-api-key`)
- `OWNER_ID` (defaults in example to `8845465939`)
- `MINI_APP_URL` (set to generated Railway HTTPS domain)
- `DATABASE_PATH=/data/toyin-cenema.json`

Optional: `CURIOUS_STREAM_API_BASE`, `DEFAULT_QUALITY`, `FORCE_JOIN_CHANNELS`, `START_IMAGE`, `MAX_VIDEO_MB`.

## Local run
`npm install && npm start`

The Express service listens on `PORT` (Railway injects this). `/health` is the health check and `/` serves the Mini App. Curious API credentials remain server-side. Mini App stream tokens are random, in-memory and expire after 30 minutes.

## Notes
The Mini App is a playback/download interface only; catalogue and search stay in the Telegram bot. Video playback depends on provider availability, browser codec support, and the provider's authorized stream URL/required headers. Provider rate limits and outages cannot be bypassed. Use only content you are authorized to access.

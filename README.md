# Agentic Video Editor (local POC)

Edit talking-head recordings by transcript: cut silences, fillers, retakes and unnecessary parts, add captions and loudness normalization, then export. Everything runs locally; only the AI operations call Claude.

## Prerequisites

- Node 24
- `ffmpeg` and `ffprobe` on your `PATH`
- `cmake` (and a C++ compiler plus `make`) to build whisper.cpp. If cmake is missing, the setup script downloads a portable copy into `vendor/`.
- Optional: `sudo apt install fonts-noto-core`. Captions are burned in with Noto Sans and fall back to another font without it.

## Setup

```bash
npm install
npm run setup:whisper   # builds whisper.cpp and downloads the small.en model into vendor/
```

Then run the app and add credentials under **Settings** (only needed for the AI operations):

- Personal use: run `claude setup-token` and paste the token as the subscription token.
- Teammates: use an Anthropic Console API key.

Subscription tokens are for your own personal use only. Use an API key when teammates use this tool.

## Run

```bash
npm run dev
```

Open <http://localhost:5173>. The API server listens on `127.0.0.1:3002`.

If a port is taken, set `WEB_PORT` (the web UI) and/or `PORT` (the API server). Both the server and Vite read them, so one command is enough:

```bash
WEB_PORT=5175 npm run dev    # UI on http://localhost:5175
```

## Data

Everything is stored under `data/` at the repository root, whichever directory the server is started from (override with `DATA_DIR`; a relative path is resolved against the repository root): `projects/` (per project: media, analysis, renders, exports and its `jobs.json`) and `settings/credentials.json` (mode 0600, never sent to the browser unmasked).

## Notes

- Preview has no loudness normalization (it is a fast, low-quality render). Export applies it (-14 LUFS).
- V1 scope: English only, 16:9 export. V2 and V3 are on the roadmap.

## Verify

Automated: `npm test && npm run typecheck`. A manual end-to-end check was run on a short synthetic English clip (silence removal, fillers, captions, loudness, restore a cut, preview, export, invalid-key failure on the AI operation only). It has **not** been run on a real 10 to 30 minute recording: please try one and check that the exported MP4 has captions in sync, no audible clicks at cuts and natural pacing.

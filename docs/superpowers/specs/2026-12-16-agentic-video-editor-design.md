# Agentic Video Editor: Design

Date: 2026-12-16
Status: approved

> **Scope change (2026-12-16, user decision):** V1 is **English only**. Everything below about Hinglish (Hinglish model, Hindi filler lists, Claude confirming ambiguous fillers, Roman-script transliteration, Devanagari fonts, the Hinglish spike) moves to a later version. `Project.language` stays in the data model (V1 value is always `'en'`) so Hinglish can be added later as new transcriber settings, filler lists and caption options, without restructuring.


## 1. Intent

An internal, locally hosted video editor that makes raw recordings look professional with AI help. It's for the company's own channels:

- **Course videos**: long teaching videos for YouTube.
- **Project demo videos**: product demos for YouTube and the blog.
- **Key-insight shorts**: reels for Instagram and YouTube Shorts (later version).

The raw footage comes in three types: **screen-only with voiceover**, **person on camera**, and **screen recording with a webcam bubble**.

**Spoken language is English or Hinglish** (Hindi and English mixed). **Typical raw recordings are 10–30 minutes long.**

The bar is "**professional, not robotic**." Cuts must keep natural pacing. Aggressive zero-gap jump cuts count as a failure even if they're technically correct.

The product grows feature by feature. Each new feature is a module that plugs in without changing or breaking existing ones (SOLID, open/closed in particular).

## 2. Goals, non-goals, anti-goals

**Goals (Version 1: cleanup)**
- Upload a video in a browser UI. It is stored on the local server.
- Apply operations, review the result, adjust, and apply more:
  - Remove silences, with a strength setting (light / medium / aggressive).
  - Remove filler words ("um", "uh", "you know"…).
  - Remove retakes: a repeated sentence where only the best take is kept (AI).
  - Remove unnecessary words or sections: rambling, false starts, off-topic asides (AI).
  - Captions.
  - Loudness normalization.
- Preview, undo and toggle every operation. The original file is never modified.
- Manual removal: select words in the transcript and remove them yourself.
- Full undo/redo (Ctrl-Z / Ctrl-Shift-Z) of any project change.
- Export 16:9 at full quality.
- Resumable: close the app or restart the server, reopen the project, and continue where you left off.
- The Claude credential can be replaced at any time from the UI without code changes.

**Later versions (out of scope now, but the architecture must allow them)**
- **Version 2, polish:** auto zoom-ins on key moments, background music with ducking, chapters plus blog text (title, description, summary), noise removal.
- **Version 3, reels:** AI picks the best moments and exports each in 9:16 with a layout per footage type: face-follow crop for camera, zoom on the active region for screen, split layout for screen + webcam bubble.

**Non-goals**
- Multi-user use, accounts, or a hosted/cloud deployment.
  - When teammates use it, **each person runs their own copy**. The server binds to `127.0.0.1` only.
- Editing several videos at once. One project is worked on at a time, though many projects can exist on disk.
- A full manual timeline editor like Premiere. Users work through operations and review, not frame-by-frame dragging.
- Generative video (avatars, voice cloning, AI B-roll generation).

**Anti-goals (failure even if it "works")**
- Choppy, breathless output: clipped word edges, no breathing room, audible clicks at cuts.
- Adding a feature requires editing other features or a central `switch` statement.
- Losing work: a crash or restart that throws away the operations applied so far.
- Destroying or degrading the original upload.

## 3. Constraints

- **Language:** Node.js + TypeScript throughout. Node 24 is installed.
- **Local only:** server and UI both run on the user's machine. Files are stored on local disk.
- **Machine:** Linux, 8 CPU cores, 31 GB RAM, **no GPU**. Transcription runs on CPU.
- **ffmpeg 4.4.2** (system package). Confirmed available: `silencedetect`, `loudnorm`, `arnndn`, `acrossfade`, `afade`, `scdet`, `subtitles`/`ass` (libass), libx264. Don't rely on filters newer than 4.4.
- **Claude access:** through `@anthropic-ai/claude-agent-sdk`. Auth is either `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`, billed to a personal Pro/Max plan) or `ANTHROPIC_API_KEY` (Console, pay-as-you-go).
  - **Policy:** the subscription token is acceptable only while one developer builds and tests on their own machine. Once teammates use the tool, switch to a Console API key. The design makes this a settings change.
- **Not a git repo yet.** The folder was empty at design time.

## 4. Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | **Edit list + plug-in operations.** Analyze the original once. Each operation is a module that reads the analysis and returns an *edit delta* (ranges to remove, captions, audio filters). The project stores the list of operations. Video is rendered from the original only for preview and export. | More upfront design. In return: features are independent, undo and resume come free, there's no generational quality loss, and it's fast to iterate. |
| B | Chain of video files: each operation cuts the video and writes a new file for the next one. | Simplest to start. Every pass re-encodes (slow, loses quality), the transcript must be redone after every cut, and undo means keeping every version. Collapses as features grow. |
| C | Claude-driven chat with free-form ffmpeg tools, and no fixed operations. | Flexible, but non-deterministic. Spends tokens on work plain code does reliably, and is hard to keep structured or to resume. |

The user picked **A**. A chat box that maps natural-language requests onto the same operations may be added later on top of A. It is not in Version 1.

## 5. Design

### 5.1 Repository layout (npm workspaces)

```
apps/server     Fastify HTTP API, job runner, adapters (ffmpeg, whisper, Claude, storage)
apps/web        React + Vite single-page UI
packages/core   Pure domain: types, Operation/Analyzer interfaces, timeline math,
                render-plan builder. No I/O, so it is fully unit-testable.
data/           Runtime storage (git-ignored)
```

`core` depends on nothing. `server` depends on `core` and implements its ports (interfaces). `web` talks to `server` over HTTP and shares type definitions from `core`.

### 5.2 Core concepts

**Source timeline.** Every time value in the system is in seconds on the *original* video, except in a rendered output. Operations never see each other's output. They all reason about the original. This is what keeps features independent and the result independent of operation order.

**Analysis.** Facts derived once from the source and cached on disk:

| Key | Produced by | Content |
|---|---|---|
| `probe` | ffprobe | duration, fps, resolution, audio streams |
| `audio` | ffmpeg | 16 kHz mono WAV for analysis |
| `transcript` | Transcriber | words: `{text, start, end, confidence}` and segments/sentences |
| `silences` | ffmpeg `silencedetect` | `{start, end}` ranges, run at a low threshold so operations can filter further |
| `loudness` | ffmpeg `loudnorm` pass 1 | measured LUFS/LRA/TP values for pass 2 |

Analyzers implement one interface:

```ts
interface Analyzer<K extends AnalysisKey> {
  key: K;
  dependsOn: AnalysisKey[];
  run(ctx: AnalyzerContext): Promise<AnalysisOf<K>>;
}
```

They run on demand. When an operation that needs `transcript` is added, the transcript runs if it isn't cached yet. Results are written to `analysis/<key>.json`. New analyzers (face boxes, scene changes) register the same way in later versions.

**Operation.** The extension point. One file per feature:

```ts
interface Operation<P> {
  type: string;                    // "remove-silence"
  label: string;                   // UI name
  description: string;
  version: number;                 // bump when logic changes; invalidates cached results
  paramsSchema: ZodType<P>;        // drives validation AND the auto-generated UI form
  defaultParams: P;
  requires: AnalysisKey[];
  run(ctx: OperationContext, params: P): Promise<EditDelta>;
}

interface EditDelta {
  removals?: Removal[];            // {id, start, end, reason, label?}
  captions?: CaptionTrack;         // word-timed, source timeline
  audio?: AudioEffect[];           // e.g. {kind:"loudnorm", measured}
  // later: transforms (zoom keyframes), overlays (music), variants (reels)
}
```

`OperationContext` gives read access to the analysis, the project, an `AiClient`, and a logger. It provides no direct file system access and no ffmpeg.

An `OperationRegistry` maps `type` to an `Operation`. Adding a feature means adding one file and one registry line. Nothing else changes.

**Operation instance** (stored in the project):

```ts
{ id, type, params, enabled, order,
  result?: EditDelta, resultKey?: string,   // cache: hash(type, version, params, analysis versions)
  overrides: { restoredRemovalIds: string[] },
  status: "pending"|"running"|"done"|"failed", error? }
```

**Composition.** A pure function in `core`:

```
compose(project) -> EditDecision {
  keptSegments: {srcStart, srcEnd}[],     // source minus union of enabled removals (minus restored)
  timeMap: src<->output mapping,          // used to remap captions and later overlays
  captions, audioEffects
}
```

The pacing rules that keep output "not robotic" are applied here, centrally. Individual operations can't each get them wrong:
- **Edge padding** around each kept segment (default ~80 ms) so words aren't clipped.
- **Minimum kept segment** (default ~300 ms). Shorter fragments merge into the neighbouring removal.
- **Minimum gap** to bother cutting (default ~150 ms).
- Silence removal leaves a **natural pause** (strength-dependent, 0.15–0.4 s) instead of zero.
- Overlapping or adjacent removals from different operations merge.

### 5.3 Version 1 operations

| Type | Needs | AI? | Behaviour / params |
|---|---|---|---|
| `remove-silence` | silences | no | `strength: light \| medium \| aggressive` maps to min silence length (≈1.0 / 0.6 / 0.35 s), threshold, and pause kept |
| `remove-fillers` | transcript | no (EN) / hybrid (Hinglish) | An editable word/phrase list per language, removing matching words with their surrounding gap. **English defaults:** um, uh, erm, ah, hmm, "you know", "I mean". **Hinglish adds:** matlab, yaani, accha, basically, "you know na". Some Hinglish words are real words in some contexts ("toh", "na", "haan", "woh"). These are marked *ambiguous* and sent to Claude to confirm each occurrence. Unambiguous ones are cut by the list alone. |
| `manual-cut` | transcript | no | The user selects words or a range in the transcript and removes them. It stores word-id ranges. There is one instance per project, created on first use. |
| `remove-retakes` | transcript | yes | Claude gets the sentence list with ids and returns groups of repeated or restarted attempts, plus which one to keep. All but the kept one are removed. |
| `remove-unnecessary` | transcript | yes | `aggressiveness: light \| medium \| strong` plus optional free-text guidance ("keep all code explanations"). Claude returns word-id ranges to drop, each with a short reason. |
| `captions` | transcript | no for English; yes for Hinglish | Style preset (font, size, position, max words per line, highlight active word). Produces a caption track. Rendered as ASS and burned in on export, and also exportable as `.srt`. **Hinglish captions default to Roman script** (how Hinglish is usually written on social media). Claude transliterates any Devanagari words **word by word, keeping each word's id and timing**. An option keeps Devanagari, which needs a bundled Devanagari-capable font (e.g. Noto Sans Devanagari) passed to libass. |
| `normalize-loudness` | loudness | no | Target −14 LUFS (YouTube/Instagram), two-pass `loudnorm` on export |

**How AI operations talk to Claude.** Claude only ever chooses among ids the code gave it, such as sentence ids or word ids. It never invents timestamps. The code converts ids back to source times. This keeps cuts exact and makes the output verifiable.

### 5.4 Claude adapter

- Port in `core`: `interface AiClient { structured<T>(req: {system, prompt, schema: ZodType<T>}): Promise<T> }`.
- Adapter in `server`: `AgentSdkAiClient`, built on `query()` from `@anthropic-ai/claude-agent-sdk` with:
  - `outputFormat: { type: "json_schema", schema }`, converted from Zod with `z.toJSONSchema(s, { target: "draft-7" })`
  - no built-in tools enabled, so Claude doesn't need to touch files or a shell
  - a small `maxTurns`
- Read `structured_output` from the `result` message. Treat `is_error`, a missing output, or `error_max_structured_output_retries` as an operation failure that is shown in the UI.
- **Model:** configurable in settings. Default `claude-opus-5-5`.
- **Transcript size:** a 10–30 minute recording is about 1.5k–6k words, which fits easily in one request. Send the whole transcript in a single call: no chunking in V1, and Claude sees full context for retakes. Add a guard that fails clearly above ~2 hours.
- **Hinglish:** prompts state that the speech may mix Hindi and English, and that Hindi words written in Roman or Devanagari script are normal speech, not noise.
- **Credential:** read at the moment each AI call is made (not cached at startup) from a local, git-ignored file `data/settings/credentials.json`, falling back to env vars.
  - The settings page lets the user paste either a setup-token or an API key, choose which is active, and run a "Test connection" check.
  - Replacing it takes effect on the next call, with no restart.
  - The UI never sends a stored secret back to the browser. It shows a masked value only.
- A `FakeAiClient` returning fixtures is used in tests.

### 5.5 Transcription

- Port: `interface Transcriber { transcribe(wavPath, opts): Promise<Transcript> }`.
- V1 adapter: **whisper.cpp**, a native binary run as a child process. It needs no Python and no GPU. Use word-level timestamps.
- Whisper tends to omit disfluencies. Pass an initial prompt that contains fillers ("Umm, uh, so, like, hmm…") so they are transcribed and `remove-fillers` can find them.
- **Per-project language setting**, chosen at upload: `English` or `Hinglish`.
  - **English:** model `small.en`. Expect a few minutes of CPU time for a 30-minute video.
  - **Hinglish:** a multilingual model, default `medium`. Expect roughly 15–30 minutes of CPU time for a 30-minute video, run as a one-time background job and cached.
    - Whisper may write Hindi words in Devanagari, translate them into English, or write them in Roman script. The adapter must keep **original words with real timings**: transcribe, don't translate.
    - Store the raw script as transcribed.
- **Risk, to check first:** Whisper's accuracy and word timing on Hinglish are the biggest unknown in the project. The first implementation task is a short spike that runs whisper.cpp (`small` and `medium`) on 2–3 real Hinglish clips and checks:
  - word timing accuracy
  - whether fillers survive
  - what script it outputs

  If quality is poor, the `Transcriber` interface allows swapping in another engine without touching operations.
- Models are configurable in settings.
- Setup of the binary and model download is a script (`npm run setup:whisper`). The app checks for it at startup and shows a clear message if it is missing.

### 5.6 Rendering

- **At upload:**
  - store the original untouched as `original.<ext>`
  - create a **working copy** `source.mp4`: constant frame rate (screen recorders and phones often record at a variable frame rate, which makes audio and video drift apart after cuts), all audio tracks mixed into one, high quality (x264 CRF ~16)
  - create a **proxy** (≈540p, fast preset) from the working copy

  All analysis and rendering use the working copy. Non-16:9 footage is kept in its original aspect ratio in V1.
- **Instant preview (main editing loop):** the browser plays the proxy and **skips removed ranges live** using `keptSegments`, which the server returns with the project state. Every toggle, restore or manual cut is reflected immediately, with no render. Captions are drawn as an HTML overlay from the caption track remapped through `timeMap`.
- **Rendered preview (optional, on demand):** shows exactly how the cuts sound. Built from the proxy using `EditDecision`:
  - `trim`/`atrim` per kept segment, then `concat`
  - very short audio fades (~10–20 ms) at each join to prevent clicks
  - captions burned in if enabled
  - fast to produce, and lets you hear what the cuts sound like
- **Final export:** from the original source with the same graph, x264 CRF ~18, AAC, captions burned in, and loudnorm pass 2 using the measured values. Output 16:9 at the source resolution.
  - Stream copy (`-c copy`) is **not** used for cut lists, because it isn't frame-accurate. A single full re-encode at export is the deliberate trade-off.
- Very long cut lists can exceed command-line limits. Write the filter graph to a file (`-filter_complex_script`).
- A `RenderPlanBuilder` in `core` turns `EditDecision` into an ffmpeg argument list as a pure function, so it can be snapshot-tested. An `FfmpegRunner` adapter executes it and parses `-progress` output.

### 5.7 Jobs and progress

- These run as **jobs**: analysis, operation runs (especially AI ones), preview renders and exports.
- An in-process job queue with **one worker** (one video at a time, CPU-bound work).
- Job state is persisted to `jobs.json` in the project folder.
- Progress is streamed to the UI over **Server-Sent Events**.
- Jobs can be cancelled. Cancelling kills the child process.
- **On server start**, any job left `running` is marked `interrupted`. The UI offers "resume", which re-queues it. Cached analysis and operation results mean little work is repeated.

### 5.8 Storage and resumability

```
data/
  settings/credentials.json, settings.json
  projects/<projectId>/
    project.json          # name, footageType, operations[], exports[], timestamps
    original.<ext>        # upload as received, never modified
    source.mp4            # CFR working copy used for analysis and rendering
    history/              # undo/redo snapshots
    proxy.mp4
    analysis/*.json
    renders/preview-*.mp4, export-*.mp4, captions-*.srt
    jobs.json
```

- Writes are atomic: write to a temp file, then rename. `project.json` is saved after every change.
- **Undo/redo:** every user change (add/remove/toggle operation, param edit, restore, manual cut) records a snapshot of the editable project state (operations and overrides, not analysis or media) in `history/`. The project keeps a cursor, and there's a cap of ~200 entries. Undo moves the cursor back and restores that snapshot. The state is a few KB, so whole-state snapshots are simpler than inverse commands. Cached operation results are reused through `resultKey`, so undo never re-runs Claude. History survives restarts.
- Storage is behind a `ProjectRepository` interface, so it can move to SQLite later without touching the domain.
- The project list page shows all projects. Opening one restores the full state.

### 5.9 HTTP API (sketch)

```
POST   /projects                     multipart upload (name, footageType, file)
GET    /projects                     list
GET    /projects/:id                 full state + composed EditDecision summary
DELETE /projects/:id
GET    /operations                   registry: type, label, description, JSON schema of params, defaults
POST   /projects/:id/operations      add {type, params}         -> queues run
PATCH  /projects/:id/operations/:op  params / enabled / order / restoredRemovalIds
DELETE /projects/:id/operations/:op
POST   /projects/:id/undo | /redo    move history cursor
POST   /projects/:id/preview         queue rendered preview (optional)
POST   /projects/:id/export          queue final export
GET    /projects/:id/events          SSE: job progress, state changes
GET    /projects/:id/media/:file     range-request streaming of proxy/renders
GET/PUT /settings, POST /settings/test-connection
```

### 5.10 UI (Version 1)

- **Projects page:** a list of projects, plus an upload form with name, footage type (camera / screen / screen + webcam), language (English / Hinglish) and the file. Upload progress is shown.
- **Editor page:**
  - **Video player** playing the latest preview, or the proxy if there is no preview yet.
  - **Operations panel:** "Add operation" lists everything in the registry. Each operation's params form is generated from its schema. Each applied operation is a card with enable/disable, edit params, re-run, delete and a status/progress indicator.
  - **Transcript view:** words that will be removed are struck through and coloured by the operation that removed them. Hovering shows the reason. Clicking a struck word or range **restores** it (an override on that operation). Selecting un-struck words and pressing Delete adds a **manual cut**. Clicking a word seeks the player.
  - **Undo/redo** buttons and keyboard shortcuts.
  - **Timeline bar:** a thin strip showing kept versus removed regions across the source duration, plus totals ("12:40 → 9:05").
  - **Export panel:** export a 16:9 MP4 and an SRT, and download them.
- **Settings page:** credential type and value (masked), test connection, model, whisper model.

The footage type is stored in V1 but only used in V3 (reels layouts).

### 5.11 Extension path (no implementation in V1, but the interfaces must allow it)

- **Zoom-ins (V2):** an operation returning `transforms` (zoom keyframes on the source timeline). The render plan builder adds `zoompan`/`crop`+`scale`.
- **Music + ducking (V2):** an operation returning an audio overlay. The render plan adds `sidechaincompress`/`amix`.
- **Chapters / blog text (V2):** an operation producing *artifacts* (text) instead of edits. `EditDelta` gains `artifacts?`.
- **Noise removal (V2):** an `AudioEffect` (`arnndn` with a bundled model).
- **Reels (V3):** a new *output kind*. An operation proposes `variants` (a source range plus a layout), each rendered separately in 9:16. Layouts are strategies keyed by footage type. New analyzers (face boxes; active screen region; the webcam-bubble box drawn by the user once in the UI) register as normal analyzers.

### 5.12 Testing

- `core`: unit tests for range math, composition and pacing rules, time mapping and render-plan snapshots. These are the highest-value tests.
- Operations: tests against fixture analysis JSON. AI operations use `FakeAiClient`.
- Server: an integration test that runs the real ffmpeg on a short generated test clip (a tone and silence pattern) to check that silence removal produces the expected output duration.
- No end-to-end browser tests in V1.

## 6. Calls made by the designer (not discussed with the user)

These were not discussed. The user should check them:
- Fastify + React/Vite + npm workspaces.
- whisper.cpp with `small.en` (English) and `medium` (Hinglish), behind a swappable interface.
- Instant in-browser preview that skips removed ranges, plus an optional rendered preview.
- A constant-frame-rate working copy made at upload. The original is kept untouched. Audio tracks are mixed into one.
- Full undo/redo through state snapshots.
- A manual-cut operation.
- Hinglish captions in Roman script by default, transliterated by Claude.
- Ambiguous Hinglish fillers confirmed by Claude.
- The whole transcript is sent in one Claude call (no chunking for 10–30 minute videos).
- Each teammate runs their own copy, bound to localhost.
- SSE for progress.
- The −14 LUFS target.
- The pacing defaults (padding 80 ms, min segment 300 ms, pause 0.15–0.4 s).
- Per-removal restore in the transcript view.
- Credentials stored in a local JSON file.

## 7. Left to the builder

- Exact Zod schemas and prompt wording for the AI operations.
- Caption visual styling details and preset names.
- The whisper.cpp build method and model download source.
- UI component library and styling.
- Exact numeric thresholds for the strength presets, starting from the values above and tuned on real footage.

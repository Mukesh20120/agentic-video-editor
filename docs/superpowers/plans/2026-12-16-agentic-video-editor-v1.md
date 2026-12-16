# Agentic Video Editor V1 (Cleanup) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A local web app where a user uploads a 10–30 minute English or Hinglish recording, applies cleanup operations, reviews and adjusts them with instant preview, undo and resume, and exports a professional 16:9 MP4 plus an SRT. The cleanup operations are silences, fillers, retakes, unnecessary words, manual cuts, captions and loudness.

**Architecture:** Non-destructive edit list.
- Analysis (probe, audio, transcript, silences) runs once per project and is cached.
- Each operation is a plug-in that turns analysis into an `EditDelta` on the source timeline.
- A pure `compose()` merges the enabled deltas into kept segments, applying the central pacing rules.
- ffmpeg renders from that decision only for previews and export.
- Claude is used only through an `AiClient` port, and only to choose among ids the code supplies.

**Tech Stack:**
- Node 24, TypeScript (ESM), npm workspaces
- Fastify 5 with `@fastify/multipart` and `@fastify/static`
- React 19 + Vite
- zod 4, vitest, tsx
- `@anthropic-ai/claude-agent-sdk`
- system ffmpeg 4.4.2, and whisper.cpp built locally

**Spec:** `docs/superpowers/specs/2026-12-16-agentic-video-editor-design.md`. Read it before any task. This plan argues from it.


## Scope change: English only (user decision, 2026-12-16)

V1 handles **English recordings only**. This overrides every Hinglish item below:
- **Task 1** is reduced to Steps 1–2 (whisper.cpp setup with the `small.en` model only), plus an English check on whisper.cpp's bundled `samples/jfk.wav` (`-ml 1 -sow -oj`). That output becomes the Task 11 fixture. Hinglish steps 3–5 are skipped and the findings doc is not written.
- **`Language`** type stays `'en' | 'hinglish'` for future use. The upload form offers English only (a fixed value, no selector). The server rejects `language !== 'en'` with 400 "Only English is supported in this version".
- **Task 5:** `fillers.ts` contains only `EN_FILLERS`. The `remove-fillers` params are `{ words: string[] }` only (no `ambiguous`, no `confirmAmbiguousWithAi`), with `aiCapable: false`. Hinglish tests are dropped.
- **Task 6:** no `ambiguousFillers`, and no transliteration in `captions` (`aiCapable: false`; it never calls AI). `CaptionStyle.script` is removed. Prompts don't mention Hinglish. The empty-transcript, unknown-id and no-timestamps tests still apply.
- **Task 7:** the Devanagari test is dropped.
- **Task 11:** `WhisperCppTranscriber` takes `{binPath, modelsDir, model: 'small.en'}`, always uses `-l en` and has no Hinglish config. The fixture comes from `jfk.wav`.
- **Task 13:** the caption font is always `Noto Sans`.
- **Task 17:** the manual end-to-end check uses a real 10+ minute English recording.
- **Review Focus 2** still applies.

## Global Constraints

- Every time value is in seconds on the **source timeline** (the CFR working copy `source.mp4`), except values that are explicitly output-timeline.
- The original upload (`original.<ext>`) is never modified. All analysis and rendering read `source.mp4` or `proxy.mp4`.
- Use only ffmpeg filters present in 4.4.2. The filter graph goes to a file (`-filter_complex_script`), never inline.
- Bind the server to `127.0.0.1` only. API prefix `/api`. Server port `3001`. Vite dev port `5173`, proxying `/api` to `3001`.
- `DATA_DIR` env var, default `./data`. Layout exactly as in spec §5.8, plus `history/` and `jobs.json`.
- Every file write that someone else reads is atomic: write `*.tmp`, then rename. This covers JSON, renders and exports.
- Default model `claude-opus-5-5`, configurable. Claude calls use `settingSources: []` (never load the user's `~/.claude` config) and no built-in tools.
- Credentials live in `data/settings/credentials.json`, are read on every AI call, and are never returned to the browser unmasked.
- Pacing defaults: `edgePadding 0.08`, `minKeptSegment 0.30`, `minCutGap 0.15`. Silence pause kept: light `0.40`, medium `0.25`, aggressive `0.15`. Silence min length: light `1.0`, medium `0.6`, aggressive `0.35`.
- Loudness target: −14 LUFS integrated, TP −1.5, LRA 11.
- Export: libx264 CRF 18 preset medium, AAC 192k, `+faststart`. Preview: CRF 28 preset veryfast, from the proxy.
- Working copy: CFR at source fps (rounded), x264 CRF 16, all audio tracks mixed (`amix`) to one stereo track. Proxy: 540p height, CRF 28 veryfast.
- Package names `@ave/core`, `@ave/server`, `@ave/web`. `core` has **no I/O and no Node-only imports**.

**Deliberate deviations from the spec** (call them out in review):
1. **Loudness is measured at export time** on the joined audio, instead of by a `loudness` analyzer. The cut changes loudness, so measuring the original is less accurate. The analyzer is dropped (YAGNI).
2. **Natural pause is applied inside `remove-silence`**, not in `compose()`, because it depends on that operation's `strength` param. `compose()` still owns padding, minimum segment and merging.
3. **Export renders per-segment intermediates, then concat-copies them** (Task 8). The obvious single-pass approaches fail on 30-minute inputs:
   - `split` + `trim` buffers frames in memory.
   - `aselect` drifts audio against video.

## Review Focus

1. **Upload with no audio stream, a corrupt file or a non-video file** → the request fails with a readable message and no project folder is left behind. Pinned in Task 10 and Task 13.
2. **A silent or music-only video** (empty transcript) → AI operations return zero removals without calling Claude, and captions produce an empty track. Pinned in Task 6.
3. **Removals covering the whole video** → `compose()` returns zero kept segments, and export is refused with "Nothing left to export". Pinned in Task 3 and Task 13.
4. **Claude credential missing, invalid or expired mid-run, or Claude returning unknown or overlapping ids** → that operation goes to `failed` with a readable error. Other operations are untouched. Unknown ids are dropped, not crashed on. Re-running after replacing the token works. Pinned in Task 6 and Task 11.
5. **Server killed during transcription or export** → on restart the job is `interrupted` and resumable. No half-written `export-*.mp4` or `analysis/*.json` is treated as complete. Pinned in Task 9 and Task 12.

---

## File Structure

```
package.json, tsconfig.base.json, vitest.workspace.ts, .gitignore, README.md
scripts/setup-whisper.sh
spikes/hinglish-whisper/run.sh                 (throwaway)
docs/spikes/2026-12-hinglish-whisper.md        (spike findings)
packages/core/src/
  types.ts            domain types (Task 2)
  ranges.ts           range math (Task 2)
  compose.ts          compose(), timeMap (Task 3)
  ports.ts            Operation, Analyzer, AiClient, Transcriber, OperationContext (Task 4)
  registry.ts         OperationRegistry, resultKey() (Task 4)
  words.ts            word-span → removal helper, sentence building (Task 4)
  operations/         one file per operation (Tasks 5–6) + index.ts (registers all)
  render/plan.ts      buildRenderPlan() (Task 8)
  render/captions.ts  toAss(), toSrt() (Task 7)
  history.ts          undo/redo snapshot logic (Task 9)
  index.ts
apps/server/src/
  config.ts, main.ts, app.ts (Fastify factory)
  storage/projectRepo.ts, storage/atomic.ts, storage/credentials.ts
  media/ffmpeg.ts (runner+progress), media/probe.ts, media/ingest.ts, media/analyzers.ts
  transcribe/whisperCpp.ts
  ai/agentSdkClient.ts
  jobs/queue.ts, jobs/events.ts
  services/analysisService.ts, services/operationService.ts, services/renderService.ts
  routes/projects.ts, routes/operations.ts, routes/render.ts, routes/settings.ts, routes/events.ts
apps/web/src/
  api.ts, main.tsx, App.tsx
  pages/ProjectsPage.tsx, pages/EditorPage.tsx, pages/SettingsPage.tsx
  editor/Player.tsx, editor/skip.ts, editor/TimelineBar.tsx, editor/Transcript.tsx,
  editor/OperationsPanel.tsx, editor/SchemaForm.tsx, editor/ExportPanel.tsx
```

Tests sit next to their source as `*.test.ts(x)`.

---

### Task 1: whisper.cpp setup and Hinglish spike (throwaway)

This tells us how to configure the transcriber. **It needs 2–3 short (1–3 min) real Hinglish clips from the user**, placed in `spikes/hinglish-whisper/clips/` (git-ignored). Ask for them if they are missing.

**Files:**
- Create: `scripts/setup-whisper.sh`, `spikes/hinglish-whisper/run.sh`, `docs/spikes/2026-12-hinglish-whisper.md`
- Modify: `.gitignore` (add `vendor/`, `spikes/**/clips/`, `spikes/**/out/`)

**Interfaces:**
- Produces: `vendor/whisper.cpp/build/bin/whisper-cli` and `vendor/whisper.cpp/models/ggml-{small.en,small,medium}.bin`.
- The findings doc fixes three values that Task 11 reads as defaults:
  - `HINGLISH_WHISPER_LANG` (`hi` | `en` | `auto`)
  - `HINGLISH_MODEL` (`small` | `medium`)
  - `TRANSCRIPT_SCRIPT` (`devanagari` | `roman` | `mixed`)

- [ ] **Step 1:** Write `scripts/setup-whisper.sh`. It must be idempotent and should:
  - clone `https://github.com/ggml-org/whisper.cpp` into `vendor/whisper.cpp` at a pinned release tag
  - `cmake -B build && cmake --build build -j --config Release`
  - download the three models with `models/download-ggml-model.sh`
  - exit non-zero with a clear message if `cmake`, `git` or a compiler is missing
- [ ] **Step 2:** Run `bash scripts/setup-whisper.sh`. Expected: `vendor/whisper.cpp/build/bin/whisper-cli --help` prints usage.
- [ ] **Step 3:** Write `spikes/hinglish-whisper/run.sh`. For each clip × {small, medium} × {`-l hi`, `-l en`, `-l auto`}:
  - extract 16 kHz mono WAV with ffmpeg
  - run `whisper-cli -m <model> -f <wav> -ml 1 -sow -oj --prompt "Umm, uh, so, matlab, accha, hmm, you know na." -t 8`
  - write the JSON to `out/` and record wall time
- [ ] **Step 4:** Run it and inspect the results. For each combination, record:
  - script output (Devanagari, Roman or translated)
  - whether "um", "uh" and "matlab" appear
  - word timing error on 10 spot-checked words (play with `ffplay -ss`)
  - speed as a × realtime factor
  - also check `en` + `small.en` on an English clip
- [ ] **Step 5:** Write the findings and the three chosen values into `docs/spikes/2026-12-hinglish-whisper.md`. If no combination gives usable word timing, **stop and report to the user** before Task 11. The spec allows swapping the engine.
- [ ] **Step 6:** Commit:
  ```bash
  git add scripts .gitignore docs/spikes spikes/hinglish-whisper/run.sh
  git commit -m "chore: whisper.cpp setup + hinglish spike findings"
  ```

---

### Task 2: Monorepo scaffold, domain types and range math

**Files:**
- Create: root `package.json` (workspaces `packages/*`, `apps/*`; scripts `test`, `typecheck`, `dev`), `tsconfig.base.json` (strict, ESM, `moduleResolution: bundler`), `vitest.workspace.ts`
- Create: `packages/core/package.json` (`"exports": "./src/index.ts"`), `packages/core/src/types.ts`, `packages/core/src/ranges.ts`, `packages/core/src/index.ts`
- Test: `packages/core/src/ranges.test.ts`

**Interfaces — Produces (`types.ts`):**
```ts
export type Seconds = number;
export interface TimeRange { start: Seconds; end: Seconds }
export type Language = 'en' | 'hinglish';
export type FootageType = 'camera' | 'screen' | 'screen-webcam';
export interface Word { id: string; text: string; start: Seconds; end: Seconds; confidence: number } // ids "w0".."wN" in order
export interface Sentence { id: string; wordIds: string[]; start: Seconds; end: Seconds; text: string } // ids "s0"..
export interface Transcript { language: Language; words: Word[]; sentences: Sentence[] }
export interface ProbeInfo { durationSec: number; fps: number; width: number; height: number; hasAudio: boolean }
export interface AnalysisMap { probe: ProbeInfo; audio: { wavPath: string }; transcript: Transcript; silences: TimeRange[] }
export type AnalysisKey = keyof AnalysisMap;
export interface Removal extends TimeRange { id: string; reason: string; label?: string; prePadded?: boolean }
export interface CaptionStyle { preset: 'clean' | 'bold-highlight'; position: 'bottom' | 'center'; maxWordsPerLine: number; script: 'roman' | 'native' }
export interface CaptionWord { wordId: string; text: string; start: Seconds; end: Seconds }
export interface CaptionTrack { style: CaptionStyle; words: CaptionWord[] }
export type AudioEffect = { kind: 'loudnorm'; targetLufs: number; truePeak: number; lra: number };
export interface EditDelta { removals?: Removal[]; captions?: CaptionTrack; audio?: AudioEffect[] }
export type OperationStatus = 'pending' | 'running' | 'done' | 'failed';
export interface OperationInstance {
  id: string; type: string; params: unknown; enabled: boolean; order: number;
  result?: EditDelta; resultKey?: string;
  overrides: { restoredRemovalIds: string[] };
  status: OperationStatus; error?: string;
}
export interface ExportRecord { id: string; createdAt: string; videoFile: string; srtFile?: string; durationSec: number }
export interface Project {
  id: string; name: string; footageType: FootageType; language: Language;
  durationSec: number; operations: OperationInstance[]; exports: ExportRecord[];
  createdAt: string; updatedAt: string;
}
export interface PacingConfig { edgePadding: number; minKeptSegment: number; minCutGap: number }
export const DEFAULT_PACING: PacingConfig = { edgePadding: 0.08, minKeptSegment: 0.3, minCutGap: 0.15 };
```

**`ranges.ts`:**
- `mergeRanges(r: TimeRange[]): TimeRange[]`: sorted, overlapping or touching merged.
- `subtractRanges(base: TimeRange, cut: TimeRange[]): TimeRange[]`
- `clampRange(r, min, max): TimeRange | null`
- `totalDuration(r: TimeRange[]): number`

- [ ] **Step 1:** Scaffold the root and the core package. `npm install -D typescript vitest tsx @types/node` and `npm install zod@^4 -w @ave/core`.
- [ ] **Step 2:** Write failing tests:
  - `mergeRanges([{0,1},{0.5,2},{3,4}])` → `[{0,2},{3,4}]`
  - touching `{0,1},{1,2}` → `[{0,2}]`
  - unsorted input
  - empty input → `[]`
  - `subtractRanges({0,10}, [{2,3},{5,6}])` → `[{0,2},{3,5},{6,10}]`
  - cut covering all → `[]`
  - cut extending past the end is clamped
- [ ] **Step 3:** Run `npx vitest run packages/core`. Expected: FAIL (module not found).
- [ ] **Step 4:** Implement `types.ts` and `ranges.ts`, exported from `index.ts`.
- [ ] **Step 5:** Run `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 6:** Commit: `git commit -m "feat(core): scaffold, domain types, range math"`.

---

### Task 3: `compose()`: pacing rules and time map

**Files:**
- Create: `packages/core/src/compose.ts`
- Test: `packages/core/src/compose.test.ts`

**Interfaces:**
- Consumes: Task 2 types and range functions.
- Produces:
```ts
export interface AttributedRemoval extends Removal { operationId: string; operationType: string }
export interface EditDecision {
  keptSegments: TimeRange[];                 // source timeline, sorted
  outputDurationSec: number;
  removals: AttributedRemoval[];             // effective (post-override) removals, unpadded, for UI
  captions?: CaptionTrack;                   // source timeline; words inside removed ranges dropped
  audio: AudioEffect[];
}
export function compose(project: Project, pacing?: PacingConfig): EditDecision;
export function sourceToOutput(t: Seconds, kept: TimeRange[]): Seconds | null; // null if t was removed
```

**Rules, in this order:**
1. Take only operations that are `enabled && status === 'done'`, in `order`.
2. Drop removals whose id is in that operation's `overrides.restoredRemovalIds`.
3. Shrink each removal **without** `prePadded` by `edgePadding` on both sides.
4. Drop removals shorter than `minCutGap`.
5. Merge.
6. Keep = subtract from `[0, durationSec]`.
7. Any kept segment shorter than `minKeptSegment` that is **between two removals** is absorbed: it's removed and the neighbours merge. The first and last segments are never absorbed.
8. Captions: the last `done && enabled` captions operation wins. Words whose midpoint falls in a removed range are dropped.
9. Audio: concatenate all effects, deduplicated by `kind` (last wins).

- [ ] **Step 1:** Write failing tests with a `makeProject(duration, ops)` fixture helper:
  - a 10 s video with one removal `{2,4}` (not prePadded) → kept `[{0,2.08},{3.92,10}]`, `outputDurationSec` 8.16 (to 1e-6)
  - a prePadded removal is not shrunk
  - a removal of 0.2 s, which shrinks to 0.04 s, is dropped
  - removals `{1,2}` and `{2.1,3}` shrink to `{1.08,1.92}`/`{2.18,2.92}`, leaving a 0.26 s island → absorbed into one cut `{1.08,2.92}`
  - a restored removal id is ignored
  - a disabled operation is ignored
  - a `failed` operation is ignored
  - **Review Focus 3:** removal `{0,10}` on a 10 s video → `keptSegments: []`, `outputDurationSec: 0`
  - `sourceToOutput(5, [{0,2},{4,10}])` → `3`, and `sourceToOutput(3, …)` → `null`
  - a caption word inside a removal is dropped
- [ ] **Step 2:** Run `npx vitest run packages/core/src/compose.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement `compose` and `sourceToOutput`.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit: `git commit -m "feat(core): compose edit decision with pacing rules"`.

---

### Task 4: Ports, registry, result cache key, word helpers

**Files:**
- Create: `packages/core/src/ports.ts`, `packages/core/src/registry.ts`, `packages/core/src/words.ts`
- Test: `packages/core/src/registry.test.ts`, `packages/core/src/words.test.ts`

**Interfaces — Produces (`ports.ts`):**
```ts
import type { ZodType } from 'zod';
export interface AiRequest<T> { system: string; prompt: string; schema: ZodType<T> }
export interface AiClient { structured<T>(req: AiRequest<T>): Promise<T> }
export interface Logger { info(msg: string, data?: object): void; warn(msg: string, data?: object): void }
export interface OperationContext {
  project: Readonly<Project>;
  analysis<K extends AnalysisKey>(key: K): AnalysisMap[K];   // throws if not in `requires`
  ai: AiClient; log: Logger; signal: AbortSignal;
}
export interface Operation<P = unknown> {
  type: string; label: string; description: string; version: number;
  paramsSchema: ZodType<P>; defaultParams: P; requires: AnalysisKey[];
  aiCapable: boolean;                              // UI shows "uses Claude"
  run(ctx: OperationContext, params: P): Promise<EditDelta>;
}
export interface TranscribeOptions { language: Language; signal: AbortSignal; onProgress(pct: number): void }
export interface Transcriber { transcribe(wavPath: string, opts: TranscribeOptions): Promise<Transcript> }
export interface AnalyzerContext { projectDir: string; project: Project; get<K extends AnalysisKey>(k: K): AnalysisMap[K]; signal: AbortSignal; onProgress(pct: number): void }
export interface Analyzer<K extends AnalysisKey> { key: K; dependsOn: AnalysisKey[]; run(ctx: AnalyzerContext): Promise<AnalysisMap[K]> }
```

**`registry.ts`:**
- `class OperationRegistry`:
  - `register(op)`: throws on a duplicate `type`
  - `get(type)`: throws `UnknownOperationError`
  - `list()`
  - `describe(): {type,label,description,aiCapable,jsonSchema,defaultParams}[]`, with `jsonSchema` from `z.toJSONSchema(op.paramsSchema, { target: 'draft-7' })`
- `resultKey(op: Operation, params: unknown, analysisVersions: Record<string,string>): string`: a stable hash (FNV-1a or similar, pure JS) of the canonical JSON (sorted keys) of `{type, version, params, analysisVersions}` for the keys in `op.requires`.

**`words.ts`:**
- `wordSpanRemoval(words: Word[], fromIdx: number, toIdx: number, pacing: PacingConfig, reason: string, id: string): Removal`
  - returns a `prePadded: true` removal that starts at `prev.end + min(edgePadding, gapBefore/2)` (or `words[from].start` if there's no previous word) and ends at `next.start - min(edgePadding, gapAfter/2)`
  - so the removed word is always fully covered, and no neighbour is ever clipped
- `buildSentences(words: Word[]): Sentence[]`: split on `.?!।` endings or gaps > 0.8 s.

- [ ] **Step 1:** Write failing tests:
  - a duplicate register throws
  - `describe()` returns a draft-07 schema with `properties` for a sample zod object
  - `resultKey` is equal for `{a:1,b:2}` and `{b:2,a:1}`, and different when `version` or an analysis version changes
  - `wordSpanRemoval` on words `[0–0.5],[0.9–1.2 "um"],[1.25–2]`, removing index 1 → start `0.58`, end `1.225`, prePadded
  - `buildSentences` splits on `।` and on a 1 s gap
- [ ] **Step 2:** Run `npx vitest run packages/core`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npx vitest run packages/core`. Expected: PASS.
- [ ] **Step 5:** Commit: `git commit -m "feat(core): operation/analyzer/ai ports, registry, result keys"`.

---

### Task 5: Deterministic operations

Covers `remove-silence`, `remove-fillers` (list part), `manual-cut` and `normalize-loudness`.

**Files:**
- Create: `packages/core/src/operations/{removeSilence,removeFillers,manualCut,normalizeLoudness,index}.ts`, `packages/core/src/operations/fillers.ts` (word lists)
- Test: `packages/core/src/operations/deterministic.test.ts`, plus `packages/core/test/fixtures/{transcript-en,transcript-hinglish,silences}.json`

**Interfaces:**
- Consumes: Task 4 ports and `wordSpanRemoval`.
- Produces: exported operation objects (`removeSilence`, `removeFillers`, `manualCut`, `normalizeLoudness`) and `createDefaultRegistry(): OperationRegistry` in `operations/index.ts`, which registers every operation including Task 6's.

| type | params (zod) | behaviour |
|---|---|---|
| `remove-silence` | `{ strength: 'light'\|'medium'\|'aggressive' }`, default `medium` | For each silence of at least min length (global constraints), emit the removal `{start + pause/2, end - pause/2}`, not prePadded. Requires `silences`. `aiCapable: false`. |
| `remove-fillers` | `{ words: string[], ambiguous: string[], confirmAmbiguousWithAi: boolean }`. Defaults come from `fillers.ts`, by project language. | Case-insensitive match on normalized text (strip punctuation). Multi-word phrases match consecutive words. Each match → `wordSpanRemoval`. Ambiguous words are handled in Task 6, so here they're skipped when `confirmAmbiguousWithAi` is false. `aiCapable: true` (it only calls Claude when the project is Hinglish and `confirmAmbiguousWithAi` is on). |
| `manual-cut` | `{ spans: {fromWordId, toWordId}[] }` | One `wordSpanRemoval` per span. Unknown ids are skipped with `log.warn`. |
| `normalize-loudness` | `{ targetLufs: number }`, default −14 | Returns `audio: [{kind:'loudnorm', targetLufs, truePeak:-1.5, lra:11}]`. Requires nothing. |

**`fillers.ts`:**
- `EN_FILLERS = ['um','uh','erm','ah','hmm','you know','i mean']`
- `HINGLISH_EXTRA = ['matlab','yaani','accha','basically','you know na']`
- `HINGLISH_AMBIGUOUS = ['toh','na','haan','woh']`
- Include the Devanagari forms (`मतलब`, `यानी`, `अच्छा`, `तो`, `ना`, `हाँ`, `वो`). Task 1's spike decides whether these appear.

Removal ids are deterministic: `${type}:${index}`. This keeps restore overrides valid across re-runs with the same params.

- [ ] **Step 1:** Write failing tests against the fixtures:
  - medium strength on silences `[{1,1.5},{3,4},{6,6.36}]` → one removal `{3.125,3.875}` (0.5 and 0.36 are below 0.6)
  - aggressive includes `{6,6.36}` → `{6.075,6.285}`
  - fillers removes "um" and "you know" but not "umbrella"
  - Hinglish default list removes "matlab" and skips "toh" when AI confirm is off
  - manual-cut with an unknown id yields no removal and one warning
  - loudness returns −14
  - `createDefaultRegistry().list()` contains all four types
- [ ] **Step 2:** Run `npx vitest run packages/core/src/operations`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npx vitest run packages/core/src/operations`. Expected: PASS.
- [ ] **Step 5:** Commit: `git commit -m "feat(core): silence, filler, manual-cut, loudness operations"`.

---

### Task 6: AI operations

Covers `remove-retakes`, `remove-unnecessary`, filler confirmation and `captions`.

**Files:**
- Create: `packages/core/src/operations/{removeRetakes,removeUnnecessary,captions,ambiguousFillers}.ts`, `packages/core/src/operations/prompts.ts`, `packages/core/test/fakeAi.ts`
- Modify: `packages/core/src/operations/removeFillers.ts` (call `ambiguousFillers` when enabled), `operations/index.ts`
- Test: `packages/core/src/operations/ai.test.ts`

**Interfaces:**
- Consumes: `AiClient`, `wordSpanRemoval`, `Transcript`.
- Produces: the operations below, plus `FakeAiClient` (test-only).
  - `FakeAiClient` is constructed with `(responder: (req) => unknown)`.
  - It records `calls: AiRequest[]`.
  - It validates the response with `req.schema.parse`, so a bad fixture fails loudly.

**The contract every AI operation follows:**
1. If `transcript.words.length === 0`, return `{}` **without calling** `ai` (Review Focus 2).
2. Send ids, never times. The prompt lists sentences as `s12: <text>` or words as `w340 text` lines.
3. The response schema returns ids only.
4. Drop unknown ids with `log.warn`. Normalize reversed ranges. Merge overlapping word ranges before converting with `wordSpanRemoval` (Review Focus 4).
5. The system prompt states that the speech may be English or Hinglish (Hindi + English, in Roman or Devanagari script), and that Hindi words are normal speech.

| type | params | AI response schema | delta |
|---|---|---|---|
| `remove-retakes` | `{}` | `{ groups: { sentenceIds: string[], keepId: string, reason: string }[] }` | Removes every sentence in the group except `keepId`, as one span per sentence. Drop a group whose `keepId` isn't in `sentenceIds`. |
| `remove-unnecessary` | `{ aggressiveness: 'light'\|'medium'\|'strong', guidance: string }` (default `light`, `''`) | `{ cuts: { fromWordId: string, toWordId: string, reason: string }[] }` | One span removal per cut, with the `reason` from Claude. |
| (filler confirm) | n/a | `{ fillerWordIds: string[] }` | The prompt lists each ambiguous occurrence with ±6 words of context. Only returned ids are removed. |
| `captions` | `CaptionStyle` (defaults `bold-highlight`, `bottom`, 4, `roman`) | Only when `language==='hinglish' && script==='roman'` and some word contains Devanagari (`/[ऀ-ॿ]/`): `{ words: { id: string, roman: string }[] }`, batched in chunks of 800 words | `captions: { style, words }` with each word's original id and timing. Text is replaced by the transliteration if one was returned, otherwise kept. |

- [ ] **Step 1:** Write failing tests:
  - retakes: sentences s0 "So today we", s1 "So today we will build", s2 …. Fake returns `{groups:[{sentenceIds:['s0','s1'],keepId:'s1'}]}` → one removal covering s0's words.
  - Fake returns an unknown id `s99` → ignored, plus a warning.
  - unnecessary: overlapping cuts `w3–w6` and `w5–w8` → one removal.
  - empty transcript → `fake.calls.length === 0` and `{}` for every AI operation.
  - fake throws `new Error('401 invalid token')` → `run` rejects with that message. Task 12 turns this into `failed`.
  - captions on an English transcript makes no AI call. A Hinglish transcript with `मतलब` gets `matlab` with the same id and timing.
  - the prompt for each AI operation contains `w`/`s` ids and no decimal timestamps (assert `!/\d+\.\d+/.test(prompt)`).
- [ ] **Step 2:** Run `npx vitest run packages/core/src/operations/ai.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement the operations and `prompts.ts`. Keep prompt wording concise and specific to the task. Exact wording is the builder's call.
- [ ] **Step 4:** Run `npx vitest run packages/core`. Expected: PASS.
- [ ] **Step 5:** Commit: `git commit -m "feat(core): AI operations for retakes, unnecessary words, filler confirm, captions"`.

---

### Task 7: Caption files (ASS + SRT)

**Files:**
- Create: `packages/core/src/render/captions.ts`
- Test: `packages/core/src/render/captions.test.ts`

**Interfaces:**
- Consumes: `CaptionTrack`, `sourceToOutput`.
- Produces:
  - `toOutputCaptions(track: CaptionTrack, kept: TimeRange[]): CaptionWord[]`: output timeline, dropping words that map to `null`.
  - `groupLines(words: CaptionWord[], maxWordsPerLine: number): { start; end; words: CaptionWord[] }[]`: break at `maxWordsPerLine`, or at a gap > 0.6 s.
  - `toSrt(lines): string`
  - `toAss(lines, style: CaptionStyle, video: {width; height}, fontName: string): string`:
    - `bold-highlight` emits one Dialogue event per word-time slice, with the active word coloured (`{\c&H00FFFF&}`). `clean` emits one event per line.
    - Font size is 5.5% of height. Bottom margin is 8% of height.

- [ ] **Step 1:** Write failing tests:
  - SRT timestamps format `00:01:02,345`
  - a line breaks after 4 words and on a 0.7 s gap
  - a word in a removed range is absent from the output, and later words are shifted by the removed duration
  - the ASS header has `PlayResX/PlayResY` equal to the video size
  - `bold-highlight` produces N events for an N-word line
  - Devanagari text survives (UTF-8)
- [ ] **Step 2:** Run `npx vitest run packages/core/src/render`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit: `git commit -m "feat(core): ASS/SRT caption generation on output timeline"`.

---

### Task 8: Render plan builder (pure)

**Files:**
- Create: `packages/core/src/render/plan.ts`
- Test: `packages/core/src/render/plan.test.ts`

**Interfaces:**
- Consumes: `EditDecision`, `ProbeInfo`.
- Produces:
```ts
export interface RenderInput {
  mode: 'preview' | 'export';
  inputPath: string; workDir: string; outputPath: string;
  decision: EditDecision; probe: ProbeInfo;
  assPath?: string;                    // already written by caller when captions exist
  fontsDir?: string;                   // passed to ass=...:fontsdir= (optional; system fonts used otherwise)
  loudnorm?: { measured: LoudnormMeasured; effect: AudioEffect };  // pass-2 values
}
export interface LoudnormMeasured { input_i: string; input_tp: string; input_lra: string; input_thresh: string; target_offset: string }
export interface RenderPlan {
  segments: { args: string[]; outFile: string; durationSec: number }[];
  concatListPath: string; concatList: string;        // ffconcat file content
  joinArgs: string[];                                 // concat demuxer -c copy -> joined.mkv
  measureArgs?: string[];                             // loudnorm pass 1 on joined (export with loudnorm only)
  finalArgs(measured?: LoudnormMeasured): string[];   // captions + loudnorm + final encode
  filterScripts: Record<string, string>;              // path -> content the caller writes
}
export function buildRenderPlan(input: RenderInput): RenderPlan;
```

**The algorithm the plan must follow** (deviation 3):
- **Snap to frames.** For each kept segment, `n = round((end-start)*fps)` and `end' = start + n/fps`.
- **Segment encode:**
  ```
  -ss start -i input -t n/fps
  -vf setpts=PTS-STARTPTS
  -af "aresample=48000,afade=t=in:d=0.012,afade=t=out:st=(n/fps-0.012):d=0.012,apad,atrim=0:n/fps"
  -c:v libx264 -crf 14 -preset veryfast (export) | -crf 26 -preset ultrafast (preview)
  -c:a pcm_s16le
  -> workDir/seg_00001.mkv
  ```
  PCM audio plus an exact atrim keeps the audio sample-exact, so concat never drifts.
- **Join:** `-f concat -safe 0 -i list.ffconcat -c copy joined.mkv`.
- **Final:**
  - input `joined.mkv`
  - the video chain gets `ass=<assPath>` if captions exist
  - the audio chain gets `loudnorm=I=-14:TP=-1.5:LRA=11:measured_I=…:linear=true` if loudnorm exists
  - written to a `-filter_complex_script` file
  - encode: export or preview settings (Global Constraints), `-movflags +faststart`, output `outputPath + '.tmp.mp4'`; the caller renames
- **Progress:** every arg list includes `-progress pipe:1 -nostats -y`.

- [ ] **Step 1:** Write failing snapshot and assertion tests:
  - 2 kept segments at fps 30 → 2 segment arg lists with `-ss 0` and `-t` multiples of 1/30, and a concat list with 2 `file` lines
  - with no captions and no loudnorm, the final script has no `ass`/`loudnorm`
  - with both, the script has `ass=` and `loudnorm=` including the `measured_I` value
  - preview mode uses `-crf 28`, export uses `-crf 18`
  - an `assPath` with spaces or a `:` is escaped for the filter syntax
  - `decision.keptSegments=[]` → `buildRenderPlan` throws `NothingToRenderError`
- [ ] **Step 2:** Run `npx vitest run packages/core/src/render/plan.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit: `git commit -m "feat(core): segment-based ffmpeg render plan"`.

---

### Task 9: Project repository, atomic writes, undo/redo history

**Files:**
- Create: `apps/server/package.json`, `apps/server/src/config.ts`, `apps/server/src/storage/{atomic,projectRepo}.ts`, `packages/core/src/history.ts`
- Test: `apps/server/src/storage/projectRepo.test.ts`, `packages/core/src/history.test.ts`

**Interfaces:**
- **`core/history.ts`** (pure):
  - `EditableState = Pick<Project,'operations'>` where each operation has `result`, `status` and `error` stripped
  - `snapshotOf(p: Project): EditableState`
  - `applySnapshot(p: Project, s: EditableState, cache: Map<string, EditDelta>): Project`: re-attaches cached results by `resultKey`. An operation without a cached result gets `status: 'pending'`.
- **`atomic.ts`:**
  - `writeFileAtomic(path, data: string | Buffer): Promise<void>`
  - `writeJsonAtomic(path, value)`
  - `readJson<T>(path): Promise<T | undefined>`
- **`config.ts`:** `config = { dataDir, port: 3001, host: '127.0.0.1', whisper: {binPath, modelsDir} }`, from env.
- **`ProjectRepository`** (class, constructed with `dataDir`):
  - `create(meta: {name, footageType, language}): Promise<{project: Project, dir: string}>`
  - `get(id)`, `list()` (newest first), `save(p)` (bumps `updatedAt`), `delete(id)`, `dirOf(id)`
  - `pushHistory(p)`, `undo(id)`, `redo(id)`, `historyState(id): {canUndo, canRedo}`
  - `readAnalysis<K>(id, k)`, `writeAnalysis<K>(id, k, v)` (writes `analysis/<k>.json` plus `analysis/versions.json` with `{[k]: sha-ish of content}`)
  - `resultCache(id): Map<string, EditDelta>`: persisted to `results/<resultKey>.json` so undo never re-runs Claude
  - History: files `history/000001.json…`, cursor in `history/cursor.json`, cap 200 (drop the oldest). A push after an undo truncates the redo tail.

- [ ] **Step 1:** Write failing tests, using a temp dir:
  - create → get round-trips, and `list` is ordered by `updatedAt` desc
  - **Review Focus 5:** simulate a crash by leaving `project.json.tmp` next to a valid `project.json` → `get` returns the valid one, and `list` ignores tmp files
  - push 3 states, undo twice → operations equal state 1; redo → state 2; a push after an undo clears redo
  - 205 pushes → 200 history files remain
  - undo restores `result` from the result cache with `status 'done'`
- [ ] **Step 2:** Run `npx vitest run apps/server/src/storage packages/core/src/history.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit: `git commit -m "feat(server): project repository, atomic writes, undo/redo history"`.

---

### Task 10: ffmpeg runner, probe, ingest, audio and silence analyzers

**Files:**
- Create: `apps/server/src/media/{ffmpeg,probe,ingest,analyzers}.ts`, `apps/server/test/makeClip.ts`
- Test: `apps/server/src/media/media.test.ts` (integration, real ffmpeg)

**Interfaces:**
- **`runFfmpeg(args: string[], opts: {signal: AbortSignal; durationSec?: number; onProgress?(pct: number): void}): Promise<{stderr: string}>`**
  - parses `out_time_us` from `-progress pipe:1`
  - kills the process with SIGKILL on abort
  - rejects with `FfmpegError` (exit code plus the last 20 stderr lines)
- **`probe(path): Promise<ProbeInfo>`:** ffprobe JSON. `fps` comes from `avg_frame_rate`. Rejects with `InvalidMediaError('No video stream found')` or `('No audio track found')` (Review Focus 1).
- **`ingest(uploadPath, dir, onProgress, signal): Promise<ProbeInfo>`:**
  - moves the upload to `original.<ext>`
  - probes it (failing early)
  - writes `source.mp4` and then `proxy.mp4`, both atomically, per Global Constraints: CFR with `-vsync cfr -r <round(fps)>`, `amix=inputs=N` when more than one audio stream
  - returns the probe of `source.mp4`
- **Analyzers** (`Analyzer<'probe'|'audio'|'silences'>`):
  - `audio` writes `analysis/audio.wav`: 16 kHz mono PCM
  - `silences` runs `silencedetect=noise=-35dB:d=0.3` on the wav and parses `silence_start/silence_end` from stderr; a trailing open silence is closed at the duration
- **`makeClip(path, pattern: {tone: number; silence: number}[])`** (test helper): generates a 320×240 test video with `lavfi` (`testsrc` + `sine`/`anullsrc` concatenated).

- [ ] **Step 1:** Write failing integration tests:
  - `makeClip` with 2 s tone / 1.5 s silence / 2 s tone → the silences analyzer returns one range of about `{2, 3.5}` (±0.1)
  - probe on a clip without audio → `InvalidMediaError` with 'No audio track found'
  - probe on a text file → `InvalidMediaError`
  - ingest produces `source.mp4` with a constant frame rate (ffprobe `r_frame_rate == avg_frame_rate`) and a proxy with height 540 or less
  - aborting `runFfmpeg` mid-run rejects within 1 s and leaves no `*.mp4` (only `.tmp` or nothing)
- [ ] **Step 2:** Run `npx vitest run apps/server/src/media`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit: `git commit -m "feat(server): ffmpeg runner, probe, ingest, audio/silence analyzers"`.

---

### Task 11: whisper.cpp transcriber, credential store, Agent SDK client

**Files:**
- Create: `apps/server/src/transcribe/whisperCpp.ts`, `apps/server/src/storage/credentials.ts`, `apps/server/src/ai/agentSdkClient.ts`
- Test: `apps/server/src/transcribe/whisperCpp.test.ts`, `apps/server/src/storage/credentials.test.ts`, `apps/server/src/ai/agentSdkClient.test.ts`

**Interfaces:**
- **`WhisperCppTranscriber implements Transcriber`**, constructed with `{binPath, modelsDir, hinglish: {lang, model}}`. The Hinglish values come from the Task 1 findings.
  - English: model `small.en`, `-l en`.
  - Runs `-ml 1 -sow -oj -of <tmp> --prompt <filler prompt> -t <cpus>` and parses progress from stderr `progress = N%` (`-pp`).
  - `parseWhisperJson(json, language): Transcript` is exported for tests:
    - one Word per segment (trimmed, empty dropped)
    - ids `w0…`
    - confidence = mean token `p` if present, else 1
    - sentences via `buildSentences`
  - Throws `TranscriberUnavailableError` if the binary or model is missing, with a message that names `npm run setup:whisper`.
- **`CredentialStore`**, constructed with `dataDir`:
  - `get(): Promise<{active: 'oauth'|'apiKey'|null; oauthToken?: string; apiKey?: string; model: string}>`, falling back to env `CLAUDE_CODE_OAUTH_TOKEN` / `ANTHROPIC_API_KEY`
  - `set(patch)`
  - `masked(): {active, oauthToken?: string /* '••••last4' */, apiKey?: string, model}`
  - The file is written with mode `0o600`.
- **`AgentSdkAiClient implements AiClient`**, constructed with `(creds: CredentialStore, queryFn = query)`. On each `structured()` call:
  - read the credentials
  - throw `NoCredentialError('Add a Claude token in Settings')` if none
  - call `queryFn({ prompt, options: { systemPrompt: system, model, outputFormat: {type:'json_schema', schema: z.toJSONSchema(schema,{target:'draft-7'})}, maxTurns: 3, settingSources: [], <no built-in tools>, env: {...process.env, CLAUDE_CODE_OAUTH_TOKEN | ANTHROPIC_API_KEY set per active, the other deleted} } })`
  - return `schema.parse(result.structured_output)`
  - throw `AiError(<readable>)` on `is_error`, a missing output or `error_max_structured_output_retries`
  - check the installed SDK's `Options` type for the option that disables built-in tools (`tools: []` or `disallowedTools`) and the exact `env` / `systemPrompt` names. `npm run typecheck` is the arbiter.
- `testConnection(): Promise<{ok: boolean; message: string}>`: a tiny structured call (`{ok: true}` schema).

- [ ] **Step 1:** Write failing tests:
  - `parseWhisperJson` on a captured sample from the Task 1 spike (commit a trimmed `fixtures/whisper-sample.json`) → word count, ids and times match
  - a missing binary → `TranscriberUnavailableError`
  - credentials: an env fallback is used when there's no file; `masked()` never contains the full token; file mode is 600
  - the client, with a stub `queryFn` yielding a success result → parsed value, and the stub received `settingSources: []` plus the `env` holding only the active credential
  - the stub yields an `is_error` result → `AiError`
  - no credentials → `NoCredentialError`, and the stub is never called
- [ ] **Step 2:** Run `npx vitest run apps/server/src/transcribe apps/server/src/storage/credentials.test.ts apps/server/src/ai`. Expected: FAIL.
- [ ] **Step 3:** Run `npm install @anthropic-ai/claude-agent-sdk zod@^4 -w @ave/server`, then implement. Add root script `"setup:whisper": "bash scripts/setup-whisper.sh"`.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit: `git commit -m "feat(server): whisper.cpp transcriber, credential store, Agent SDK AI client"`.

---

### Task 12: Job queue, events, analysis and operation services

**Files:**
- Create: `apps/server/src/jobs/{queue,events}.ts`, `apps/server/src/services/{analysisService,operationService}.ts`
- Test: `apps/server/src/jobs/queue.test.ts`, `apps/server/src/services/services.test.ts`

**Interfaces:**
- **`EventBus`:** `publish(projectId, event: ServerEvent)`, `subscribe(projectId, fn): () => void`.
  ```ts
  type ServerEvent =
    | { kind: 'job'; job: JobRecord }
    | { kind: 'project'; projectId: string }
  ```
- **`JobRecord`:**
  ```ts
  {
    id; projectId;
    type: 'ingest' | 'analysis' | 'operation' | 'preview' | 'export';
    label; status: 'queued' | 'running' | 'done' | 'failed' | 'interrupted' | 'cancelled';
    progress: number; error?; payload: unknown; createdAt;
  }
  ```
- **`JobQueue`**, constructed with `(repoDir resolver, bus)`:
  - `register(type, handler: (job, ctx: {signal, progress(pct)}) => Promise<void>)`
  - `enqueue(projectId, type, label, payload): JobRecord`, `cancel(jobId)`, `list(projectId)`
  - `recover(): Promise<void>` marks every `running` record in each `jobs.json` as `interrupted`
  - `resume(jobId)` re-queues an interrupted or failed job with the same payload
  - one worker, FIFO
  - persists to `<projectDir>/jobs.json` on every state change
  - progress publishes are throttled to 4/s
- **`AnalysisService`**, constructed with `(repo, analyzers: Analyzer[], transcriber)`:
  - `ensure(projectId, keys: AnalysisKey[], ctx)` resolves dependencies in topological order and runs only the keys not already cached
  - `transcript` is an Analyzer wrapping `Transcriber` (depends on `audio`)
- **`OperationService`**, constructed with `(repo, registry, analysis, ai, queue, bus)`:
  - `add(projectId, type, params?): OperationInstance`: validates params with zod (400 on error), sets status `pending`, pushes history, enqueues an `operation` job
  - `update(projectId, opId, patch: {params?, enabled?, order?, restoredRemovalIds?})`: a params change re-enqueues the job; the other fields don't
  - `remove(projectId, opId)`
  - `runJob(job)`:
    1. ensure `requires`
    2. compute `resultKey`; on a cache hit, set `done` immediately without calling `run`
    3. otherwise `run`, store the result in the cache, set `done`
    4. on any error, set `failed` with `error = err.message`
  - every mutation pushes history and publishes a `project` event

- [ ] **Step 1:** Write failing tests, with fake analyzers, a fake transcriber and `FakeAiClient`:
  - two jobs run sequentially, never concurrently
  - cancel aborts the signal and sets `cancelled`
  - **Review Focus 5:** write a `jobs.json` with a `running` record → after `recover()` it's `interrupted`; `resume` runs it again
  - an operation whose AI throws `'401 invalid token'` → status `failed`, error contains '401'; another operation in the same project stays `done`; after swapping the fake to succeed, re-running gives `done`
  - adding the same type with the same params a second time is a cache hit (the fake AI is called once)
  - `ensure(['transcript'])` runs `audio` first, then `transcript`; a second `ensure` runs nothing
  - invalid params → `ValidationError`
- [ ] **Step 2:** Run `npx vitest run apps/server/src/jobs apps/server/src/services`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit: `git commit -m "feat(server): job queue with recovery, analysis and operation services"`.

---

### Task 13: Render service and HTTP API

**Files:**
- Create: `apps/server/src/services/renderService.ts`, `apps/server/src/app.ts`, `apps/server/src/main.ts`, `apps/server/src/routes/{projects,operations,render,settings,events}.ts`
- Test: `apps/server/src/routes/api.test.ts` (Fastify `inject`), `apps/server/src/services/render.e2e.test.ts` (real ffmpeg)

**Interfaces:**
- **`RenderService.runJob(job)`** for payload `{mode: 'preview'|'export'}`:
  1. `compose`
  2. if no kept segments, fail with 'Nothing left to export' (Review Focus 3)
  3. write the ASS (Task 7) using `probe` size and font `Noto Sans` (`Noto Sans Devanagari` when `script === 'native'`). Both are installed system-wide on the dev machine (checked with `fc-list`). At startup, `main.ts` warns if `fc-list` lacks either.
  4. `buildRenderPlan`, write the filter scripts, run the segments, then join
  5. for export with loudnorm: run `measureArgs` and parse the loudnorm JSON from stderr
  6. run the final args, rename `.tmp.mp4` → `renders/{preview|export}-<timestamp>.mp4`, and for export write the SRT and append an `ExportRecord`
  7. delete the work dir

  Progress is weighted: segments 60%, join 5%, final 35%.
- **`buildApp(deps): FastifyInstance`.** Routes follow spec §5.9, all under `/api`:
  - `POST /api/projects` (multipart: `name`, `footageType`, `language`, `file`; limit 8 GB):
    - streams the upload to a temp file, creates the project, then runs **ingest synchronously inside an `ingest` job**, which returns 202 with `{projectId, jobId}`
    - if ingest fails, the project folder is deleted and the job's error is readable
    - every upload is stored under fixed names, whatever the original filename was (spaces, unicode)
  - `GET /api/projects/:id` returns `{project, decision: compose(project), history: {canUndo, canRedo}, jobs, transcript?: Transcript}`
  - `GET /api/operations` returns `registry.describe()`
  - `GET /api/projects/:id/media/:file` serves only a whitelist (`proxy.mp4`, `renders/*`) via `@fastify/static` `sendFile`, with range support; anything else is 404
  - `GET /api/projects/:id/events` is SSE (`text/event-stream`, a heartbeat every 15 s)
  - `PUT /api/settings` accepts `{active?, oauthToken?, apiKey?, model?}`; `GET /api/settings` returns `masked()`
  - `POST /api/settings/test-connection`
  - `POST /api/jobs/:jobId/cancel` and `POST /api/jobs/:jobId/resume` (resume re-queues interrupted or failed jobs)
  - `POST /api/projects/:id/export` returns 409 `{error:'Nothing left to export'}` when `decision.keptSegments` is empty
  - errors return `{error: string}` with a 400/404/409/500 status
- **`main.ts`:** wires everything, calls `queue.recover()` and listens on `127.0.0.1:3001`.

- [ ] **Step 1:** Write failing API tests, with services backed by temp dirs, `FakeAiClient` and a fake transcriber:
  - **Review Focus 1:** uploading a text file → 202, then the ingest job ends `failed` with 'No video stream found' and `GET /api/projects` doesn't list the project
  - a valid `makeClip` upload → ingest `done`, and project GET returns a decision whose `outputDurationSec` equals the duration
  - `GET /api/operations` lists all 7 types
  - add `remove-silence` → after the job, the decision is shorter
  - undo → the decision returns to full length; redo → shorter again
  - `GET /api/settings` after a PUT with a token never contains the token
  - media route: `../project.json` → 404; a Range request on `proxy.mp4` → 206
  - export with everything removed (`manual-cut` across all words) → 409
- [ ] **Step 2:** Write the failing e2e test: `makeClip` 2 s tone / 2 s silence / 2 s tone / 2 s silence / 2 s tone → add `remove-silence` (medium) and `normalize-loudness`, export → the output mp4 exists. ffprobe gives:
  - duration ≈ `10 - 2×(2 - 0.25 - 0.16)` = 6.82 s (±0.15)
  - audio and video stream durations within 0.05 s of each other
  - no `.tmp` files left in `renders/`
- [ ] **Step 3:** Run `npx vitest run apps/server/src/routes apps/server/src/services/render.e2e.test.ts`. Expected: FAIL.
- [ ] **Step 4:** Implement.
- [ ] **Step 5:** Run `npm test`. Expected: all PASS.
- [ ] **Step 6:** Manual check: `npm run dev -w @ave/server`, then `curl -s 127.0.0.1:3001/api/operations | head`. Expected: JSON listing the operations.
- [ ] **Step 7:** Commit: `git commit -m "feat(server): render service and HTTP API"`.

---

### Task 14: Web app shell, API client, projects page and upload

**Files:**
- Create: `apps/web/{package.json,vite.config.ts,index.html}`, `apps/web/src/{main.tsx,App.tsx,api.ts}`, `apps/web/src/pages/ProjectsPage.tsx`
- Test: `apps/web/src/api.test.ts`

**Interfaces:**
- Consumes: the HTTP API from Task 13 and types from `@ave/core`.
- Produces in `api.ts`:
  - `api.listProjects()`, `api.getProject(id)`
  - `api.uploadProject(form, onProgress)`, via XHR so it can report upload progress
  - `api.listOperations()`, `api.addOperation`, `api.updateOperation`, `api.deleteOperation`
  - `api.undo`, `api.redo`, `api.preview`, `api.exportVideo`, `api.cancelJob`, `api.resumeJob`
  - `api.getSettings`, `api.putSettings`, `api.testConnection`
  - `api.subscribe(projectId, onEvent): () => void` (EventSource)
  - `api.mediaUrl(projectId, file)`
  - all calls throw `ApiError(message)` built from the server's `{error}`
- Routing (React Router): `/` projects, `/p/:id` editor, `/settings`.

- [ ] **Step 1:** Write failing tests with mocked `fetch`: a non-2xx response with `{error:'x'}` → `ApiError('x')`; `mediaUrl` encodes the path.
- [ ] **Step 2:** Run `npx vitest run apps/web`. Expected: FAIL.
- [ ] **Step 3:** Implement the scaffold (`npm create vite` equivalent by hand, React 19, react-router), `api.ts` and `ProjectsPage`:
  - project list with name, duration, language, last edited, and delete
  - upload form: name, footage type, language, file
  - upload progress bar, then an ingest job progress bar (via SSE), then navigate to the editor when done
  - ingest errors shown inline
- [ ] **Step 4:** Run `npx vitest run apps/web`. Expected: PASS. Manual check: `npm run dev` (root script runs server and web together), upload a real clip, and see it ingest and appear in the list.
- [ ] **Step 5:** Commit: `git commit -m "feat(web): app shell, API client, projects page with upload"`.

---

### Task 15: Editor, part 1: instant-preview player, caption overlay, timeline bar

**Files:**
- Create: `apps/web/src/pages/EditorPage.tsx`, `apps/web/src/editor/{skip.ts,Player.tsx,TimelineBar.tsx}`
- Test: `apps/web/src/editor/skip.test.ts`

**Interfaces:**
- Produces:
  - `skip.ts`:
    - `nextPlayableTime(t: number, kept: TimeRange[]): number | null`: returns `t` if inside a kept segment, else the next segment's start, else `null` (end)
    - `activeCaptionWords(t, words: CaptionWord[], maxWordsPerLine): {line: CaptionWord[]; activeId?: string}`
  - `Player` props: `{ src, kept, captions?, onTime(t), seekRequest?: {t, nonce} }`. It plays the proxy on the source timeline. Its `requestVideoFrameCallback` / `timeupdate` loop calls `nextPlayableTime` and seeks over removed ranges, and it draws the caption overlay from source-time caption words.
  - `TimelineBar` props: `{ duration, kept, removals: AttributedRemoval[], currentTime, onSeek }`. Removed regions are coloured per `operationType`, with totals text `12:40 → 9:05`.
- `EditorPage` loads `getProject`, subscribes to events, and refetches on `project` or `job` done events.

- [ ] **Step 1:** Write failing tests:
  - `nextPlayableTime(2.5, [{0,2},{4,6}])` → `4`, `(1,…)` → `1`, `(7,…)` → `null`
  - `activeCaptionWords` returns the 4-word line containing `t` and marks the active id
- [ ] **Step 2:** Run `npx vitest run apps/web/src/editor`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npx vitest run apps/web`. Expected: PASS. Manual check: with a `remove-silence` operation added via curl, playback in the editor visibly jumps over silences and the timeline shows the cut regions.
- [ ] **Step 5:** Commit: `git commit -m "feat(web): instant-preview player, caption overlay, timeline bar"`.

---

### Task 16: Editor, part 2: transcript, operations panel, undo/redo

**Files:**
- Create: `apps/web/src/editor/{Transcript.tsx,OperationsPanel.tsx,SchemaForm.tsx}`
- Modify: `apps/web/src/pages/EditorPage.tsx`
- Test: `apps/web/src/editor/SchemaForm.test.tsx`, `apps/web/src/editor/Transcript.test.tsx` (vitest + @testing-library/react + jsdom)

**Interfaces:**
- **`SchemaForm`** props: `{ schema: JSONSchema7; value; onChange }`. Renders:
  - `enum` → select
  - `boolean` → checkbox
  - `number` → number input
  - `string` → text input (textarea when the property title or name contains `guidance`)
  - `array` of strings → a comma-separated chip input
  - an `object` → nested fieldset

  Unknown types fall back to a JSON textarea.
- **`Transcript`** props: `{ words: Word[]; removals: AttributedRemoval[]; currentTime; onSeek(t); onRestore(operationId, removalId); onManualCut(fromWordId, toWordId) }`.
  - Words whose midpoint lies in a removal are struck through and coloured by operation, with a `title` holding the reason.
  - Clicking a struck word → `onRestore`.
  - Clicking an un-struck word → `onSeek`.
  - Selecting words with the mouse, then Delete/Backspace → `onManualCut`.
  - The current word is highlighted.
  - Virtualize, or render in sentence blocks; 6k words must stay responsive.
- **`OperationsPanel`** shows:
  - an "Add operation" menu from `listOperations()`, labelled "uses Claude" where `aiCapable`
  - one card per instance: label, status or progress, error text in red with a **Retry** button, an enable toggle, params via `SchemaForm` with Apply, and delete
- **EditorPage** shows undo/redo buttons and Ctrl/Cmd-Z, Ctrl/Cmd-Shift-Z (ignored while typing in inputs).
  - `onManualCut` adds a span to the project's single `manual-cut` instance, creating it if missing.
  - `onRestore` patches `restoredRemovalIds`.

- [ ] **Step 1:** Write failing tests:
  - `SchemaForm` for the `remove-silence` schema renders a select with 3 options, and changing it calls `onChange({strength:'aggressive'})`
  - `Transcript`: a word inside a removal has `text-decoration: line-through` and clicking it calls `onRestore('op1','remove-fillers:0')`; selecting 2 words and pressing Delete calls `onManualCut('w3','w4')`
- [ ] **Step 2:** Run `npx vitest run apps/web/src/editor`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npx vitest run apps/web`. Expected: PASS. Manual check on a real clip:
  - add fillers and silence → struck words appear
  - restore one → it plays again
  - manual cut → skipped
  - undo ×3 → back to the start
  - restart the server → state is intact
- [ ] **Step 5:** Commit: `git commit -m "feat(web): transcript review, operations panel, undo/redo"`.

---

### Task 17: Export panel, settings page, README

**Files:**
- Create: `apps/web/src/editor/ExportPanel.tsx`, `apps/web/src/pages/SettingsPage.tsx`, `README.md`
- Test: `apps/web/src/pages/SettingsPage.test.tsx`

**Interfaces:**
- **`ExportPanel`:**
  - "Render preview" and "Export 16:9" buttons, with progress from job events
  - interrupted or failed jobs show **Resume** or **Retry**
  - a list of `project.exports` with download links for the MP4 and SRT
  - the button is disabled with the hint "Nothing left to export" when `keptSegments` is empty
- **`SettingsPage`:**
  - a radio for the active credential (Claude subscription token / API key)
  - password inputs that show the masked current value as a placeholder and send only edited fields
  - a model text field defaulting to `claude-opus-5-5`
  - a "Test connection" button showing the message
  - a note: "Subscription tokens are for your own personal use only. Use an API key when teammates use this tool."
- **`README.md`:** prerequisites (Node 24, ffmpeg, cmake), `npm install`, `npm run setup:whisper`, `claude setup-token` or an API key → Settings, `npm run dev`, open `http://localhost:5173`, and the data location.

- [ ] **Step 1:** Write a failing test: `SettingsPage` never renders the unmasked token, and saving with only the model changed sends `{model}` without token fields.
- [ ] **Step 2:** Run `npx vitest run apps/web/src/pages`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test && npm run typecheck`. Expected: all PASS. Manual end-to-end check on a real 10+ minute Hinglish recording:
  - silences (medium), fillers, retakes, unnecessary (light), captions, loudness
  - review and restore one cut
  - export
  - the MP4 plays with captions in sync, there are no audible clicks at cuts, and the pacing sounds natural
  - an invalid token gives a readable failure on the AI operations only
- [ ] **Step 5:** Commit: `git commit -m "feat(web): export panel, settings page; docs: README"`.

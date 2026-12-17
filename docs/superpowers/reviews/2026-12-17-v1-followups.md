# V1 follow-ups (deferred and parked findings)

These findings came out of the per-task reviews and the final whole-branch review of V1 (d58c5f6..f5f7a14). None of them blocked the merge. The triage is the final reviewer's. Minors 2, 12, 13 and 14 were fixed in the final fix wave and are left out here.

## Final review: minor findings not yet fixed

1. **Shutdown does not abort the running job.**
   - **Where:** `apps/server/src/main.ts:44-48`.
   - **Problem:** SIGTERM leaves ffmpeg or whisper children orphaned. In dev, `tsx watch` restarts on every save, and the orphan keeps 8 whisper threads busy while the new process's `render.recover()` deletes its work dir.
   - **Fix:** add `queue.shutdown()`, which aborts `current.controller` and awaits the worker (with a timeout of about 5 s) before `app.close()`.
3. **AI calls cannot be cancelled.**
   - **Where:** `packages/core/src/ports.ts` (`AiRequest`), `apps/server/src/ai/agentSdkClient.ts:55`.
   - **Problem:** spec §5.7 says cancelling kills the child process. Today a project DELETE or job cancel waits for Claude to return, and the call is still billed.
   - **Fix:** add `signal?: AbortSignal` to `AiRequest`, pass `ctx.signal` from the ops, and pass an `abortController` to `query()`.
4. **The result cache reads every result file on each job and each undo, and `results/` grows without bound.**
   - **Where:** `apps/server/src/storage/projectRepo.ts:162-174`, used at `operationService.ts:219`.
   - **Problem:** every manual-cut edit adds a file.
   - **Fix:** add `getResult(id, key)`, which reads `results/<key>.json` directly. `applySnapshot` only needs the keys referenced in the snapshot.
5. **SSE reconnect does not refetch.**
   - **Where:** `apps/web/src/api.ts:118-124` and `EditorPage.tsx:30-42`.
   - **Problem:** after a server restart, EventSource reconnects but the page misses the interrupted-job and recovered-op state.
   - **Fix:** call `load()` from `es.onopen`.
6. **There is no "Re-run" button for done ops** (spec §5.10 lists re-run on every card).
   - **Where:** `apps/web/src/editor/OperationsPanel.tsx:110-115`.
   - **Problem:** Retry only appears on failure. A re-run also hits the result cache, so an AI op cannot be re-asked without changing params. Either add a "re-ask Claude" option that bypasses the cache for AI ops, or document that re-run means changing params.
7. **The Settings page has no whisper-model field** (spec §5.10).
   - **Where:** `apps/web/src/pages/SettingsPage.tsx`.
   - **Problem:** this is acceptable while V1 is English-only with a single `small.en` model. Note it as a deliberate deviation.
8. **Preview caption lines are grouped on the source timeline, export lines on the output timeline.**
   - **Where:** `apps/web/src/editor/skip.ts:17` (comment says "exactly like the burned-in export"), and `renderService.ts:100`.
   - **Problem:** where cuts remove a gap longer than `LINE_GAP_SEC`, the line breaks differ. Fix the comment, or group on `toOutputCaptions` output.
9. **Export temp disk usage is high.**
   - **Where:** `apps/server/src/services/renderService.ts:118-130`.
   - **Problem:** CRF14 segments plus a copied `joined.mkv` come to roughly twice the output size, which is several GB for 30 minutes of 1080p.
   - **Fix:** delete the `seg_*.mkv` files right after the join. Separately, consider `-g` of about 2 s at ingest (`ingest.ts:40`) so each per-segment input seek decodes less. Hundreds of segments each decoding up to an 8 s GOP adds minutes.
10. **Uploads with no audio track fail with raw ffmpeg text** ("Stream map '0:a:0' matches no streams").
    - **Where:** `apps/server/src/media/ingest.ts:33-35`.
    - **Fix:** check for `nAudio === 0` and either add `anullsrc` or throw a readable error.
11. **Whisper runs without DTW token timestamps.**
    - **Where:** `apps/server/src/transcribe/whisperCpp.ts:69-72`.
    - **Problem:** whisper.cpp's default word offsets can be off by 100–300 ms, which risks the "clipped word edges" anti-goal for filler and manual cuts. Verify on the user's real 10–30 minute recording and consider `-dtw small.en`. This is a recommendation; I could not verify it here.
**Deferred minors that I am promoting into this list** (see the triage below for the rest):

## Parked after the final fix wave

- N-1 I-1 start-of-job race window (undo during job's file read can leave op pending) — Ruling: real but narrow; deferred; fix later by re-checking op when finish() returns 'stale'
- N-2 done op may flash 'running' for ms — Ruling: cosmetic, self-heals
- N-3 pre-existing manual-cut results keep positional ids; restore no-ops until params change — Ruling: no real projects exist yet; no migration needed for POC

## Deferred minor findings from the per-task reviews

This is the raw list from the per-task reviews. Some items were resolved later, or judged moot by the final reviewer: the T1 build type, T2 zero-length cuts, T9 PORT env, T10 proxy cleanup, T14 Settings.active, the T5 targetLufs bounds, the T6 prompt wording, the T13 cleanup try/catch and the T15 groupLines memo.

- **Task 1:** fixture has machine-specific systeminfo/params.model — tests must not assert on them
- **Task 1:** cmake -B build sets no CMAKE_BUILD_TYPE (whisper.cpp CMakeLists defaults to Release, verify at final review); nproc not portable to macOS
- **Task 3:** caption test doesn't distinguish final vs pre-padding ranges (add midpoint 2.04 kept / island word dropped)
- **Task 3:** boundary check exact — removal ending 9.98 on 10s leaves ~0.1s tail; consider "within edgePadding of boundary" if seen in real footage
- **Task 5:** targetLufs unbounded (suggest min(-70).max(0)); multi-word filler matches across long pauses
- **Task 6:** no safeguard against Claude cutting a large fraction of transcript; decimal-regex test could false-fail on numeric words
- **Task 6:** prompt says "ids that appear below" though list is above; chained retakes keep both B and C (conservative)
- **Task 7:** ASS backslash escaped as \\ (libass renders two); zero-length highlight events at cut boundaries dropped by libass; missing ASS carry test
- **Task 9:** no parent-dir fsync after rename; PORT not read from env
- **Task 9:** versionLocks map never pruned; invalid-id tests don't cover save/pushHistory/writeAnalysis/putResult; analysis key not runtime-validated (route layer must validate keys/files)
- **Task 10:** -vsync deprecated in newer ffmpeg; source left without proxy if proxy step fails (caller handles); countAudioStreams double ffprobe
- **Task 10:** odd-dim test spawnSync ignores FFMPEG_BIN/status; proxy not checked for odd source
- **Task 11:** whisper progress regex misses lines split across chunks; AiError includes r.result text; brief chmod window
- **Task 12:** no trailing progress publish after throttle; ProjectLocks module singleton
- **Task 12:** stale test 2s poll could flake on slow machine; finish-throws path untested
- **Task 13:** preview pruning may 404 an in-flight Range request; no tests for oversized/aborted upload or non-multipart 406
- **Task 13:** plan doc still says port 3001; cleanupIncompleteProjects lacks per-project try/catch; DELETE 500 if job won't stop in 10s
- **Task 14:** ProjectsPage stop() should set finished=true (post-unmount onJob/navigate)
- **Task 14:** Settings.active may be '' from server (settings.ts maps null→'') — check in Settings task
- **Task 14:** web vite.config imports vitest/config but vitest not a web devDependency (hoisting)
- **Task 14:** no tests for uploadProject XHR / ProjectsPage behaviour
- **Task 14:** strictPort 5173 conflicts with testpulse's vite on this machine (known trade-off)
- **Task 15:** Player pressing play at/after last kept end re-pauses; should seek to kept[0].start
- **Task 15:** Player fallback path can start a 2nd rAF loop on pause+play same frame (cancel raf in onPlay)
- **Task 15:** per-frame setTime re-renders page; memoize groupLines on [captions], consider throttling (10-30 min videos)
- **Task 15:** EditorPage overlapping load() race / stale detail on id change / refetch error dropped
- **Task 15:** seek nonce should use functional setState (cosmetic)
- **Task 15:** TimelineBar duration<=0 → NaN%; click target not keyboard-accessible
- **Task 15:** no automated tests for TimelineBar / Player loop
- **Task 16:** restore/manual-cut PATCHes built from stale state, not serialised — rapid successive edits can overwrite each other
- **Task 16:** current-word highlight can be lost when that word's removed state changes
- **Task 16:** drag-select click guard checks any page selection, not only transcript
- **Task 17:** TranscriptLoader catalog stays null if listOperations fails (only manual-cut counts)
- **Task 17:** AgentSdkAiClient configDir optional — without it ambient ~/.claude could be used (main.ts always passes it)
- **Task 17:** TranscriptLoader add-test last assertion doesn't prove starting cleared (failure tests do)
- **Task 17:** enabling a disabled already-done manual-cut shows "transcript not generated" + Load (rerun) — pre-existing path

## Rulings challenged by the final reviewer


- **Ledger line 135 (manual-cut restore removes span n): accept the outcome, but the reasoning only went halfway.** The ruling correctly spotted that positional ids break after later edits, but every op has the same problem whenever its params change (I-2). With content-stable ids (the I-2 fix), manual-cut restore could use `restoredRemovalIds` like the other ops. Removing the span is still acceptable UX.
- **Ledger line 143 ("Load transcript" creates an empty manual-cut): accept.** Side effect worth knowing: it adds a history entry, so the first Ctrl-Z after loading removes the empty op. That is harmless, because the transcript stays cached.
- **Ledger line 154 (env strip plus private `CLAUDE_CONFIG_DIR`): accept.** Note that `CredentialStore.get()` still falls back to the server's own `CLAUDE_CODE_OAUTH_TOKEN`/`ANTHROPIC_API_KEY` env when nothing is stored, as spec §5.4 requires. Such an env credential shows masked in Settings, but "Clear" cannot remove it. Worth a one-line hint in the UI later.
- I accept every other ruling (port 3002, boundary padding, pure `final()`, no loudnorm in preview, Host allowlist including 5173, manual-cut kept out of the Add menu, English-only E2E).


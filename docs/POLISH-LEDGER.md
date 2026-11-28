# deskcurt — Deferred Polish Ledger

Everything deliberately deferred during the 19 tasks of deskcurt v0, so the
next session starts from a written list instead of re-deriving it. Not a
roadmap — an inventory. Items are grouped by theme; none is scheduled.

## Renderer

- **Unvirtualized render for very large conversations.** The reading pane and
  card/row lists render all items. ~5k+ messages in one conversation will
  chunk. Virtualize (or window) the body list if real libraries get that big.
- **Reading-pane refresh double-fetch.** Task 16's `refreshRows` triggers a
  redundant `library:list` alongside `library:search` on some transitions —
  works, but two IPC round-trips where one would do.
- **Hook extraction trigger.** `useLibrarySearch` / `useStarred` should be
  extracted out of `App.tsx` when it next grows meaningfully (currently
  ~430 lines and stable).
- **Grid keyboard nav.** Cards need roving tabindex (arrow-key movement
  across the grid); the reading pane needs a real focus trap + `inert`
  background when open. Star keyboard access is done; traversal is not.
- **`aria-sort` on list/grid headers.** Sortable headers don't announce
  current sort state.
- **PNG thumbnails for grid cards (v0.1).** Grid cards are text-only; small
  first-message thumbnails would help scanning.
- **PDF/text render for shares.** Shared/exported conversations have no
  rendered output beyond the app; PDF or plain-text export is unimplemented.
- **Single-flight UI disable for the zip and paste doors.** Imports are
  single-flighted in the core, but the zip-drop and paste affordances stay
  interactive during an import — double submits queue instead of being
  visibly disabled.

## Main process

- **`main.ts` lifecycle module extraction at >150 lines.** Currently 84
  lines; extract deep-link/argv/lifecycle wiring if it grows past ~150.
- **Import cancel/timeout.** A big zip sweep cannot be cancelled and has no
  watchdog timeout — a hung converter wedges the flight until process exit.
- **Rebuild-in-worker when libraries grow.** `rebuildIndex` runs on the main
  process thread; fine at v0 sizes, will freeze the window on large
  libraries.
- **Dedup heuristic v1.** Dedup keys on title, so a conversation that grows
  (re-export with more messages, same title) is a false-negative — the new
  export is skipped. Move to conversation-id keying when real ChatGPT/Claude
  exports land in libraries. Related known gap: non-ASCII speaker prefixes
  in the paste-import heuristic splitter can mis-split dialogue lines.
- **Paste size cap.** Clipboard paste imports have no explicit size limit;
  a multi-MB paste converts synchronously on the main thread.

## Packaging / platform

- **macOS `.icns` and Linux icons.** Only `build/icon.ico` exists; mac/linux
  builds would ship with default icons.
- **ChatGPT converter npm promotion.** The chatgpt converter lives in-repo
  (vendored from curt-convert patterns); if it stabilizes, promote to its
  own npm package alongside curt-claudeai/curt-wildchat.

## Process

- **Midnight-straddling tool runs.** Any scripted run (watch ingest, rebuild
  logs) that crosses midnight gets ambiguous dates in its log lines; only
  matters if logs become load-bearing.

## From the final review pass (2026-11-27)

- **Per-source micro-instructions in the Needs help tray.** Each failure
  line just shows the reason; per-source hints (e.g. "claude.ai exports go
  through the zip door") would make recovery self-serve.
- **ViewMode persistence.** GRID/LIST and sort prefs reset on restart; only
  default read mode persists today.
- **Lite mode code-block styling.** LITE bodies render code fences as plain
  mono paragraphs; no dedicated block styling.
- **Tray/menu dropped from v0 architecture.** No system tray or app menu;
  window close = quit.
- **Association status is static text.** Settings About states the .curt /
  curtis:// registration as installed; it does not read the registry, so an
  uninstalled-but-running instance shows a stale claim.
- **Cold-start deep-link failure banner loss (I4).** A .curt argv arriving
  at process start imports before the renderer subscribes to
  library:changed; failures at cold start never surface a banner.
- **Watch-ingest flight-gate bypass.** Watch-folder ingests don't share the
  import single-flight gate with import:paths/import:zip — a watch event
  mid-sweep can interleave.
- **`--radius-full` token definition.** Referenced as a radius value but
  never defined in theme.css tokens.
- **Ship-gate electron-builder CI smoke.** CI builds but never packages;
  an electron-builder --win dry-run job would catch packaging regressions
  (like the Task 18 icon/association wiring) before manual gates.

## Accepted v0 behaviors (documented, not bugs)

- Smoke-launch creates `%APPDATA%\deskcurt` cache dirs before a library is
  picked; harmless, cleaned for the ship-gate.
- Uninstall leaves `%APPDATA%\deskcurt` userData on disk (standard NSIS
  per-user behavior).
- No code signing — SmartScreen will warn on first install.

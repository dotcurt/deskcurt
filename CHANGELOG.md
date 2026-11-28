# Changelog

## 0.1.0 — 2026-11-28

Initial release.

- Local-first .curt library: every conversation lands as a .curt file you own,
  in a folder you control (Dropbox/Drive-sync it for free). No account, no
  network calls in the core loop.
- Five import doors: file picker/drag-drop, bulk export ZIP sweep (ChatGPT +
  claude.ai), copy-paste with speaker split, watch-folder auto-ingest, and
  .curt file association + curtis:// deep links.
- Windows Explorer-style library: grid ↔ list toggle with reading pane.
- Two view modes: curt normal (dev: indices, timestamps, tool calls) and
  curt lite (bubbles, day headers, tool runs collapsed).
- FTS5 search (sanitized, quote-safe), source/starred filters, stars.
- Settings: library folder (cloud-syncable), watched folders, default read
  mode, index rebuild, read-only degradation banner.
- Windows NSIS installer; macOS/Linux deferred (see docs/POLISH-LEDGER.md).

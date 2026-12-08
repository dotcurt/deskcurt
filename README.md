# deskcurt

The desktop library for `.curt` conversations. Local-first file explorer for
your AI history — drop a ChatGPT export zip, a claude.ai export, a `.curt`
file, or paste raw text, and browse it all in one searchable, starrable
library.

**Status: v0 shipped** (Windows installer first — macOS/Linux builds are
deferred; see `docs/POLISH-LEDGER.md`).

- Downloads & docs: [dotcurt.org](https://dotcurt.org)
- Sibling of [dropcurt](https://github.com/dotcurt) (mobile)
- Format: [dot_curt](https://github.com/dotcurt/dot_curt)
- `.curt` file association and `curtis://` deep links are registered by the
  Windows installer; a packaged app also re-registers `curtis://` at launch

## Install

```
winget install dotcurt.deskcurt
```

Or download the installer from [Releases](https://github.com/dotcurt/deskcurt/releases).
The build is unsigned — SmartScreen will warn; **More info → Run anyway**.

## Develop

```
npm ci
npm run dev         # electron-vite dev
npm test            # vitest (unit + integration, jsdom rig)
npm run typecheck   # tsc --noEmit
npm run build       # electron-vite build
npm run dist        # NSIS installer -> dist/deskcurt-<version>.exe
npm run test:e2e    # build, then Playwright against the real app
npm run test:corpus # generate the large corpus, build, run the corpus specs
npm run test:all    # npm test + npm run test:e2e
```

## Testing

`npm test` runs vitest over `tests/unit` and `tests/integration`. The renderer
suites run in jsdom and `electron` is stubbed (`tests/stubs/electron-stub.ts`),
so nothing launches. `tests/integration/entry.test.ts` asserts the compiled
entry in `out/` and skips until `npm run build` has run.

`npm run test:e2e` runs the Playwright suite in `tests/e2e/*.e2e.ts` against the
real built app. Each test launches the app from `out/` with its userData and
library in a fresh temp folder, so the suite never touches `~/deskcurt` or
`%APPDATA%\deskcurt`. Windows are created invisible and never take focus, so
you can keep working while it runs. Artifacts land in `test-results/`; set
`E2E_RUN=<name>` to run several checks side by side in one checkout. One spec
at a time: `npx playwright test tests/e2e/00-harness.e2e.ts` (harness smoke,
a few seconds).

The suite covers the app-behavior journeys: first run, library switch, every
import door, search, sort and filters, grid and list views, reading pane, star,
REVEAL, persistence across relaunch, watch folders, index rebuild, deep-link
argv and second instance.

Tests marked `test.fixme` are known app bugs: each one asserts the intended
behavior and its reason line says what is wrong, so they show as skipped until
the bug is fixed.

What needs a real interactive desktop stays manual, in
[tests/e2e/ship-gate.md](tests/e2e/ship-gate.md): Explorer double-click on a
`.curt` file, OS drag-and-drop, COPY then paste into Explorer, the installer
and uninstaller, and `curtis://` from a browser address bar.

The large-corpus specs (`40-corpus-scale`, `41-corpus-edge`) skip themselves
unless `DESKCURT_E2E_CORPUS=1` is set and `tests/corpus/manifest.json` exists.
The corpus is generated from WildChat (ODC-BY) and never committed; see
[tests/CORPUS.md](tests/CORPUS.md). Generate and run:

```powershell
$env:DESKCURT_E2E_CORPUS = '1'; npm run test:corpus
```

```bash
DESKCURT_E2E_CORPUS=1 npm run test:corpus
```

MIT — see [LICENSE](LICENSE).

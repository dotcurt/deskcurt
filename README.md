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
  Windows installer

## Install

```
winget install dotcurt.deskcurt
```

Or download the installer from [Releases](https://github.com/dotcurt/deskcurt/releases).
The build is unsigned — SmartScreen will warn; **More info → Run anyway**.

## Develop

```
npm ci
npm run dev      # electron-vite dev
npm test         # vitest (unit + integration, jsdom rig)
npm run build    # electron-vite build
npm run dist     # NSIS installer -> dist/
```

MIT — see [LICENSE](LICENSE).

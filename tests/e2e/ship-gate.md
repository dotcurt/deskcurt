# deskcurt — desktop ship gate (manual, Windows)

The app-behavior journeys are automated in `tests/e2e/*.e2e.ts`. They launch
the real built app and cover first run, library switch, every import door, the
import banner and Needs help tray, search, sort and filters, grid and list
views, the reading pane, star, REVEAL, persistence across relaunch, watch
folders, index rebuild, and deep-link argv through the second instance. Run
them first:

```
npm run test:e2e
```

CI runs the same suite on every push (windows-latest).

This file is only what a headless run cannot do: steps that need a real
interactive desktop — Explorer, the OS clipboard, the installer, a browser's
address bar.

Run top to bottom against the freshly built installer. Every step has an
expected outcome. If a step fails, write one line on the `FAIL:` line under it
and keep going — the ledger of failures at the bottom is the ship decision.

Convention: `[ ]` unticked = not done / failed. `[x]` = passed.
`FAIL:` lines are the only allowed annotations.

---

## 0. Prepare

- [ ] `npm run dist`.
      Expected: `dist/deskcurt-<version>.exe` (`deskcurt-0.1.0.exe` at the
      version in package.json).

- [ ] Create a 3-conversation ChatGPT export zip in `%TEMP%`:

```powershell
# From the repo root
node -e "
const fs=require('fs'),AdmZip=require('adm-zip');
const base=JSON.parse(fs.readFileSync('tests/fixtures/chatgpt-conversations.json','utf8'))[0];
const mk=(t,first)=>({...base,title:t,mapping:{...base.mapping,
  a:{...base.mapping.a,message:{...base.mapping.a.message,content:{parts:[first]}}}}});
const z=new AdmZip();
z.addFile('conversations.json',Buffer.from(JSON.stringify([
  mk('Kyoto trip planning','flights to kyoto in april'),
  mk('sourdough starter','feeding schedule day 3'),
  mk('rust vs go','error handling ergonomics')])));
const out=require('path').join(process.env.TEMP,'deskcurt-smoke.zip');
z.writeZip(out);
console.log('wrote',out);
"
```

Expected: prints the zip path, no error.

- [ ] Create a library folder: `%TEMP%\deskcurt-lib` (empty).

## 1. Install

- [ ] Run `dist/deskcurt-<version>.exe`. Choose "Install for me only",
      allow the desktop shortcut.
      Expected: installer completes, desktop shortcut `deskcurt` exists,
      app launches (installer's run-at-end) or launches from the shortcut.

- [ ] Point the app at `%TEMP%\deskcurt-lib`: through the empty-state box on
      a true first run, or Settings when `~/deskcurt` already holds a library.
      Expected: the library view shows zero cards, no errors.

- [ ] `.curt` association in Explorer: right-click `tests/fixtures/real.curt`
      → Open With → deskcurt is offered.
      Expected: "Curt conversation" / deskcurt listed.

- [ ] Protocol key, after the install and BEFORE the first launch:
      `reg query HKCU\Software\Classes\curtis`.
      Expected on a clean machine: the key exists and `shell\open\command`
      points at `%LOCALAPPDATA%\Programs\deskcurt\deskcurt.exe`. The installer
      writes it from `build.protocols` in package.json (an all-users install
      writes the same key under HKLM).

      Known leftover case: on a machine that ran an unpacked dev build, a
      per-user `curtis` key can be left pointing at `electron.exe`. The
      installer did NOT overwrite it on a real machine. If the key points
      anywhere but the installed exe, write a `FAIL:` line with the target you
      saw and continue — the next step is the repair check.

- [ ] Launch the app once, quit it, run the same `reg query` again.
      Expected: `shell\open\command` points at the installed exe. A packaged
      app re-registers the protocol itself at launch (`src/main/main.ts`), so
      this also repairs the leftover case above.

FAIL:

## 2. Drag-and-drop (real OS drop)

- [ ] Drag `%TEMP%\deskcurt-smoke.zip` from Explorer onto the window.
      Expected: 3 cards land, titles: "Kyoto trip planning", "sourdough
      starter", "rust vs go". No failure banner.

FAIL:

## 3. File association end-to-end (Explorer double-click)

- [ ] Copy `tests/fixtures/real.curt` to `%TEMP%\association-test.curt`.
      Double-click it in Explorer.
      Expected: deskcurt comes to front (single instance), imports the file
      into the current library, a 4th card appears, reading pane selects it.

FAIL:

## 4. `curtis://` from a browser address bar

- [ ] Open this in a browser address bar (accept the browser's open-app prompt
      if it shows one):

```
curtis://open?path=C%3A%5CTemp%5Cassociation-test.curt
```

      (URL-encode your own `%TEMP%` path.) `path` is the only form checked
      here; `curtis://open/<url-encoded path>` is parsed by the same code.
      Expected: same behavior as section 3 — import + selection.

FAIL:

## 5. Missing-file link (failure surfacing)

- [ ] Create `%TEMP%\ghost.curt` (copy of `real.curt`). Double-click it once
      so it imports. Delete `%TEMP%\ghost.curt` in Explorer. Open
      `curtis://open?path=<URL-encoded path to ghost.curt>` in the browser.
      Expected: app stays up, a failure banner appears naming the import
      failure (routes into Needs help when dismissed). No crash.

FAIL:

---

## 6. File clipboard (win32, live clipboard)

The main-side logic is unit-tested (`tests/unit/fileClipboard.test.ts`); this
is the only live-clipboard verification — no automated run may share your
interactive clipboard.

- [ ] Open a conversation, click COPY in the reading pane.
      Expected: inline note "copied — paste into any folder to save it".
- [ ] In Explorer, open `%TEMP%`, press Ctrl+V.
      Expected: the `.curt` file appears in the folder (a real CF_HDROP file
      drop, set via PowerShell SetFileDropList — Electron's writeBuffer API was
      removed in Electron 45).
- Non-win32 behavior is unit-pinned; no manual step on mac/linux (not shipped
      in v0).

FAIL:

## 7. Uninstall sanity (optional but cheap)

- [ ] Uninstall from Settings > Apps. Re-check: desktop shortcut gone,
      `%APPDATA%\deskcurt` userData remains (fine — noted). What the
      uninstaller leaves of the `.curt` association and the `curtis` key
      (Settings > Apps, and `reg query HKCU\Software\Classes\curtis`) is not
      verified: write what you see on the `FAIL:` line. A lingering
      association entry is acceptable for v0 (the next install rewrites it).
      Expected: uninstall completes without errors. SKIP if you plan to keep
      the install.

FAIL:

---

## 8. Release install: SmartScreen and winget

The build is unsigned. A locally built installer carries no mark-of-the-web,
so SmartScreen only fires on a downloaded copy — use the one from the release.

- [ ] SmartScreen: double-click the downloaded installer.
      Expected: "Windows protected your PC"; **More info → Run anyway** and
      the install proceeds.
- [ ] winget, once the release is published and its manifest has merged:
      `winget install dotcurt.deskcurt`.
      Expected: install completes, desktop shortcut exists, app launches.
      Not verifiable from a local build.

FAIL:

---

## 9. Update-feed integrity

The updater is check-only (`autoDownload = false` in `main.ts`), so this step
verifies the feed — no in-app download or install is exercised.

- [ ] `latest.yml` `path` field matches an uploaded release asset name
      EXACTLY (else the update feed 404s on the first real check). The
      build makes this a no-op: the artifact name is dash-native
      (`deskcurt-${version}.${ext}` — `win.artifactName` in package.json,
      pinned by `tests/unit/updaterPolicy.test.ts`) and the feed is the
      GitHub release (`build.publish`: dotcurt/deskcurt). Verify on the live
      release: download `latest.yml`, read its `path`, and confirm a release
      asset with that exact filename exists.
      Expected: `deskcurt-<version>.exe` in the yml, the same file in the
      assets. No other `.exe` asset with a name that differs from `path` (a
      space-named `deskcurt Setup <version>.exe` diverges from the feed).

FAIL:

---

## Ship decision

All steps green → ship.
Any FAIL → record here, triage against docs/POLISH-LEDGER.md (ship-blocker
vs deferred polish) before deciding.

# deskcurt v0 — Ship Gate (manual smoke, Jordan)

Run top to bottom against the freshly built installer
(`dist/deskcurt Setup 0.1.0.exe`, built from `fa0cc42`). Every step has an
expected outcome. If a step fails, write one line on the `FAIL:` line under it
and keep going — the ledger of failures at the bottom is the ship decision.

Convention: `[ ]` unticked = not done / failed. `[x]` = passed.
`FAIL:` lines are the only allowed annotations.

---

## 0. Prepare test material

- [ ] Create a 3-conversation ChatGPT export zip in `%TEMP%`:

```powershell
# From E:\dev\projects\deskcurt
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
- [ ] Create a watch folder: `%TEMP%\deskcurt-watch` (empty).

## 1. Install

- [ ] Run `dist/deskcurt Setup 0.1.0.exe`. Choose "Install for me only",
      allow the desktop shortcut.
      Expected: installer completes, desktop shortcut `deskcurt` exists,
      app launches (installer's run-at-end) or launches from the shortcut.
- [ ] Verify `.curt` association: right-click `tests/fixtures/real.curt` →
      Open With → deskcurt is offered (and is default after step 4).
      Expected: "Curt conversation" / deskcurt listed.
- [ ] Verify protocol registration (registry only, no browser round-trip
      needed): `reg query HKCU\Software\Classes\curtis` (or
      Settings > Apps > Default apps > choose defaults by link type shows
      CURTIS → deskcurt).
      Expected: key exists pointing at the installed exe.

FAIL:

## 2. First run

- [ ] Launch deskcurt fresh (close any instance first).
      Expected: empty-state pitch — headline "Your AI history, as files."
      with a click-to-browse box and "DROP FILES ANYWHERE — OR CLICK TO BROWSE".
- [ ] Click the empty-state box and pick `%TEMP%\deskcurt-lib`.
      Expected: pitch is replaced by the library view (zero cards), no errors.

FAIL:

## 3. Zip import

- [ ] Drag `%TEMP%\deskcurt-smoke.zip` onto the window (or drop anywhere).
      Expected: 3 cards land, titles: "Kyoto trip planning", "sourdough
      starter", "rust vs go". No failure banner.

FAIL:

## 4. Search, view modes, read modes

- [ ] Type `kyoto` in the search box.
      Expected: list narrows to the "Kyoto trip planning" card only;
      clearing the box restores all 3.
- [ ] Toggle GRID / LIST in the toolbar.
      Expected: cards vs stacked rows, both render, star controls present
      in both.
- [ ] Toggle NORMAL / LITE.
      Expected: NORMAL shows full rendered conversation; LITE shows the
      stripped mono text version of the same conversation.

FAIL:

## 5. Star + persistence

- [ ] Star "Kyoto trip planning" (star control on the card).
      Expected: star fills (★), card appears under sidebar "Starred".
- [ ] Quit deskcurt fully, relaunch.
      Expected: library still points at `%TEMP%\deskcurt-lib`, all 3
      conversations present, star still starred, Starred view still shows it.

FAIL:

## 6. File association end-to-end

- [ ] Make a `.curt` copy in %TEMP%: copy `tests/fixtures/real.curt` to
      `%TEMP%\association-test.curt`. Double-click it in Explorer.
      Expected: deskcurt comes to front (single instance), imports the file
      into the current library, a 4th card appears, reading pane selects it.
- [ ] Deep-link via protocol (optional, browser): open
      `curtis://open/<url-encoded path to association-test.curt>` in a
      browser address bar.
      Expected: same behavior — import + selection.

FAIL:

## 7. Missing-file deep link (failure surfacing)

- [ ] Create `%TEMP%\ghost.curt` (copy of real.curt). Double-click it once
      so it imports. Delete `%TEMP%\ghost.curt` in Explorer.
      Double-click the (now gone) file's shortcut again — or re-run the same
      curtis:// URL from step 6.
      Expected: app stays up, a failure banner appears naming the import
      failure (routes into Needs help when dismissed). No crash.

FAIL:

## 8. Watch folder

- [ ] Settings → add `%TEMP%\deskcurt-watch` as a watch folder.
      Expected: folder appears in the watch list with an active dot.
- [ ] Drop a second ChatGPT zip (re-run the step-0 node snippet with a 4th
      title, or just re-zip the same 3 — dedup will skip them) into
      `%TEMP%\deskcurt-watch`.
      Expected: ingest happens automatically within a few seconds; new cards
      appear without any drag.
- [ ] Remove the watch folder in Settings.
      Expected: folder leaves the list / dot goes inactive; no orphan errors.

FAIL:

## 9. Rebuild index

- [ ] Settings → Rebuild index.
      Expected: note reads "rebuilt: N conversations" where N equals the
      conversation count in the sidebar All pill.
- [ ] Corrupt a file: write garbage bytes into one `.curt`/export file inside
      the library folder, then rebuild again.
      Expected: rebuild completes; corrupt file is skipped or surfaced in
      Needs help — count still matches the healthy set; app does not crash.

FAIL:

## 10. Read-only library (negative, optional)

- [ ] Create `%TEMP%\deskcurt-ro`, make it read-only (file Properties or
      `attrib +r`), point the library at it via Settings.
      Expected: read-only banner appears (`role=status`), import buttons/
      drops disabled or rejected with the banner; switching back to the
      normal library restores full function.

FAIL:

## 11. Second instance

- [ ] With deskcurt running, run again with an argument from a terminal:
      `& "$env:LOCALAPPDATA\Programs\deskcurt\deskcurt.exe" "$env:TEMP\association-test.curt"`
      Expected: no second window; the existing instance imports the file
      (single-instance lock forwards argv via second-instance).

FAIL:

## 12. Uninstall sanity (optional but cheap)

- [ ] Uninstall from Settings > Apps. Re-check: desktop shortcut gone,
      `%APPDATA%\deskcurt` userData remains (fine — noted), association
      entry may linger until next install (acceptable for v0).
      Expected: uninstall completes without errors. SKIP if you plan to keep
      the install.

FAIL:

---

## 13. File clipboard (win32, live-clipboard smoke)

The main-side logic is unit-tested; this is the only live-clipboard
verification (headless agent runs cannot share your interactive clipboard).

- [ ] Open a conversation, click the COPY control in the reading pane.
      Expected: inline note "copied — paste into any folder to save it".
- [ ] In Explorer, open `%TEMP%`, press Ctrl+V.
      Expected: the `.curt` file appears in the folder (real CF_HDROP file
      drop, set via PowerShell SetFileDropList — Electron's writeBuffer API
      was removed in Electron 45).
- [ ] Non-win32 behavior is unit-pinned (`tests/unit/fileClipboard.test.ts`);
      no manual step on mac/linux (not shipped in v0).

FAIL:

---

## 14. Update-feed integrity

- [ ] `latest.yml` `path` field matches an uploaded release asset name
      EXACTLY (else the update feed 404s on the first real update). The
      build makes this a no-op — artifact names are dash-native
      (`deskcurt-${version}.${ext}`, pinned by
      `tests/unit/updaterPolicy.test.ts`) — but verify on the live release:
      download `latest.yml` from the GitHub release, read its `path`, and
      confirm a release asset with that exact filename exists.
      Expected: `deskcurt-0.1.0.exe` in the yml, `deskcurt-0.1.0.exe` in the
      assets. The old dot-named `deskcurt Setup 0.1.0.exe` assets must NOT
      be present (they diverge from the feed).

FAIL:

---

## Ship decision

All steps green → ship v0.1.0.
Any FAIL → record here, triage against docs/POLISH-LEDGER.md (ship-blocker
vs deferred polish) before deciding.

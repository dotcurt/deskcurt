import { expect } from '@playwright/test'
import type { Page } from '@playwright/test'

/**
 * Locators for the real renderer markup (src/renderer/src/components).
 * Prefer these over raw selectors in specs; add new ones here rather than
 * re-deriving class names in a spec file.
 */

export const ui = {
  search: (page: Page) => page.getByRole('textbox', { name: 'Search' }),

  viewMode: (page: Page) => page.getByRole('group', { name: 'View mode' }),
  readMode: (page: Page) => page.getByRole('group', { name: 'Read mode' }),
  grid: (page: Page) => page.getByRole('group', { name: 'View mode' }).getByRole('button', { name: 'GRID', exact: true }),
  list: (page: Page) => page.getByRole('group', { name: 'View mode' }).getByRole('button', { name: 'LIST', exact: true }),
  normal: (page: Page) => page.getByRole('group', { name: 'Read mode' }).getByRole('button', { name: 'NORMAL', exact: true }),
  lite: (page: Page) => page.getByRole('group', { name: 'Read mode' }).getByRole('button', { name: 'LITE', exact: true }),

  importBtn: (page: Page) => page.getByRole('button', { name: 'IMPORT', exact: true }),
  pasteBtn: (page: Page) => page.getByRole('button', { name: 'PASTE', exact: true }),

  // ---- empty library pitch ----
  emptyTitle: (page: Page) => page.getByRole('heading', { level: 1, name: 'Your AI history, as files.' }),
  emptyBox: (page: Page) => page.getByRole('button', { name: /Your AI history, as files\./ }),
  noMatch: (page: Page) => page.locator('.no-match'),

  // ---- cards / rows (exact title match) ----
  cards: (page: Page) => page.locator('.grid .card'),
  rows: (page: Page) => page.locator('.rows .row'),
  card: (page: Page, title: string) => page.locator('.grid .card').filter({ has: page.locator('.card-title', { hasText: exact(title) }) }),
  row: (page: Page, title: string) => page.locator('.rows .row').filter({ has: page.locator('.row-title', { hasText: exact(title) }) }),
  cardTitles: (page: Page) => page.locator('.grid .card-title'),
  rowTitles: (page: Page) => page.locator('.rows .row-title'),
  /** The star control on a card or row; `starred` is the control's CURRENT state. */
  star: (page: Page, title: string, starred = false) =>
    page.getByRole('button', { name: `${starred ? 'Unstar' : 'Star'} ${title}`, exact: true }),

  // ---- sidebar ----
  sidebar: (page: Page) => page.getByRole('navigation', { name: 'Sources and views' }),
  view: (page: Page, name: 'All' | 'Starred') =>
    page.getByRole('navigation', { name: 'Sources and views' }).locator('.sidebar-item', { hasText: new RegExp(`^${name}`) }),
  source: (page: Page, source: string) =>
    page
      .getByRole('navigation', { name: 'Sources and views' })
      .locator('.sidebar-item', { hasText: new RegExp(`^${escapeRegExp(source)}`) }),
  sidebarCount: (page: Page, name: string) =>
    page
      .getByRole('navigation', { name: 'Sources and views' })
      .locator('.sidebar-item', { hasText: new RegExp(`^${escapeRegExp(name)}`) })
      .locator('.sidebar-count'),
  openSettings: (page: Page) => page.getByRole('button', { name: 'Open settings' }),

  // ---- import banner + needs-help tray ----
  banner: (page: Page) => page.locator('.import-banner'),
  /** One line per imported file: its text only (no ✓ / ✕ mark). */
  bannerItems: (page: Page, state?: 'converted' | 'failed' | 'unsupported') =>
    page.locator('.import-banner .import-item' + (state == null ? '' : `.${state}`) + ' .body'),
  bannerProgress: (page: Page) => page.locator('.import-progress'),
  dismissBanner: (page: Page) => page.getByRole('button', { name: 'Dismiss import results' }),
  needsHelp: (page: Page) => page.locator('.needs-help'),
  needsHelpBadge: (page: Page) => page.locator('.needs-help .needs-help-badge'),
  needsHelpHead: (page: Page) => page.locator('.needs-help .needs-help-head'),
  needsHelpItems: (page: Page) => page.locator('.needs-help .needs-help-item'),
  needsHelpItemTags: (page: Page) => page.locator('.needs-help .needs-help-item-tag'),
  needsHelpReasons: (page: Page) => page.locator('.needs-help .needs-help-item-reason'),
  clearAllHelp: (page: Page) => page.getByRole('button', { name: 'CLEAR ALL', exact: true }),

  // ---- reading pane ----
  pane: (page: Page) => page.getByRole('region', { name: 'Reading pane' }),
  paneTitle: (page: Page) => page.locator('.reading-title'),
  paneClose: (page: Page) => page.getByRole('button', { name: 'Close reading pane' }),
  paneExpand: (page: Page) => page.getByRole('button', { name: 'Expand reading view' }),
  paneNormalMessages: (page: Page) => page.locator('[data-testid="normal-content"]'),
  paneLiteMessages: (page: Page) => page.locator('[data-testid="lite-msg-content"]'),
  paneLoading: (page: Page) => page.locator('.reading-loading'),
  paneError: (page: Page) => page.locator('.reading-error'),
  paneDialog: (page: Page) => page.getByRole('dialog', { name: 'Reading pane' }),
  /** REVEAL — safe: the harness stubs Explorer. */
  reveal: (page: Page) => page.getByRole('button', { name: 'REVEAL', exact: true }),

  // ---- paste dialog ----
  pasteDialog: (page: Page) => page.getByRole('dialog', { name: 'Paste import' }),
  pasteTitle: (page: Page) => page.getByRole('textbox', { name: 'Title', exact: true }),
  pasteText: (page: Page) => page.getByRole('textbox', { name: 'Conversation text' }),
  pasteSubmit: (page: Page) => page.getByRole('button', { name: 'IMPORT PASTE', exact: true }),
  pasteClose: (page: Page) => page.getByRole('button', { name: 'Close paste import' }),

  // ---- settings screen ----
  settings: (page: Page) => page.locator('.settings'),
  settingsPath: (page: Page) => page.locator('.settings .settings-path').first(),
  closeSettings: (page: Page) => page.getByRole('button', { name: 'Close settings' }),
  changeLibrary: (page: Page) => page.getByRole('button', { name: 'CHANGE', exact: true }),
  watchInput: (page: Page) => page.getByRole('textbox', { name: 'Absolute folder path to watch' }),
  watchAdd: (page: Page) => page.getByRole('button', { name: 'ADD', exact: true }),
  watchRemove: (page: Page, folder: string) => page.getByRole('button', { name: `Remove watch ${folder}`, exact: true }),
  watchRows: (page: Page) => page.locator('.settings .watch-dot'),
  watchRowOff: (page: Page, folder: string) =>
    page.locator('.settings .settings-row', { hasText: folder }).locator('.watch-dot-off'),
  watchEmpty: (page: Page) => page.locator('.settings-empty'),
  watchError: (page: Page) => page.locator('.settings-error'),
  rebuildIndex: (page: Page) => page.getByRole('button', { name: 'REBUILD INDEX', exact: true }),
  settingsNote: (page: Page) => page.locator('.settings .settings-note'),
  /** Why the last CHANGE was refused; absent when it was not. */
  libraryError: (page: Page) => page.locator('.settings .settings-section', { hasText: 'LIBRARY' }).locator('.settings-error'),
  defaultReadMode: (page: Page) => page.getByRole('group', { name: 'Default read mode' }),
  defaultReadNormal: (page: Page) => page.getByRole('group', { name: 'Default read mode' }).getByRole('button', { name: 'NORMAL', exact: true }),
  defaultReadLite: (page: Page) => page.getByRole('group', { name: 'Default read mode' }).getByRole('button', { name: 'LITE', exact: true }),

  // ---- read-only banner ----
  readOnlyBanner: (page: Page) => page.getByRole('status').filter({ hasText: 'library is read-only' })
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** `hasText` is substring + case-insensitive by default; this pins it to the exact text. */
function exact(text: string): RegExp {
  return new RegExp(`^${escapeRegExp(text)}$`)
}

/** The import banner while a zip sweep runs. */
export async function expectBannerProgress(page: Page, text: RegExp): Promise<void> {
  await expect(ui.bannerProgress(page)).toHaveText(text)
}

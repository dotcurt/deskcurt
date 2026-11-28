/**
 * Vitest alias target for 'electron'. Importing the real electron package in
 * a plain-node vitest worker runs electron's index.js, which silently
 * downloads the ~120MB Electron binary MID-TEST whenever its postinstall
 * didn't land (path.txt missing) — several concurrent workers racing on that
 * download segfaulted the CI forks pool (run 46146929756). No unit/integration
 * test exercises real electron APIs; the suites that need electron-shaped
 * values vi.mock('electron') themselves, which still wins over this alias.
 * Export surface mirrors every named import src/ uses.
 */
export const app = {}
export const contextBridge = {}
export const ipcMain = {}
export const ipcRenderer = {}
export const BrowserWindow = class {}
export const dialog = {}
export const shell = {}
export const webUtils = {}

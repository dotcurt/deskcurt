import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: {
          // Explicit entry: electron-vite's default resolution picks
          // src/main/index.ts (the DB module) before main.ts, silently
          // shipping an app with no BrowserWindow. Key 'main' emits
          // out/main/main.js, matching package.json's main field.
          main: path.resolve(__dirname, 'src/main/main.ts'),
          // The bulk-import zip sweep worker, emitted as a sibling file the
          // main process resolves at runtime via __dirname (src/main/zip.ts).
          'convert-worker': path.resolve(__dirname, 'src/main/worker/convert-worker.ts')
        }
      }
    }
  },
  preload: {},
  renderer: {
    plugins: [react()]
  }
})

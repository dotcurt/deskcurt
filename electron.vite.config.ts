import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: {
          // Keep the default main entry name so electron-vite's out/main
          // layout (and the package.json main field) stays as-is.
          index: path.resolve(__dirname, 'src/main/index.ts'),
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

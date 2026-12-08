import { afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'

// Vitest globals are off, so Testing Library never registers its own
// cleanup. Without it a rendered root outlives the jsdom environment and the
// React scheduler fires into a torn-down window ("window is not defined"),
// which fails the run after every test has passed (#19). A no-op where
// nothing was rendered.
afterEach(() => {
  cleanup()
})

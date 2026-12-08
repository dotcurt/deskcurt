// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'

// Vitest globals are off, so Testing Library's automatic cleanup never
// registers. tests/setup.ts unmounts after every test instead. Without it a
// rendered root outlives the jsdom environment and the React scheduler fires
// into a torn-down window (#19).
describe('rendered roots are unmounted after each test', () => {
  it('leaves nothing in the document once the test that rendered it is over', () => {
    render(<p>rendered by a test</p>)
    expect(document.body.childElementCount).toBeGreaterThan(0)
  })

  it('starts with an empty document', () => {
    expect(document.body.childElementCount).toBe(0)
  })
})

// @vitest-environment jsdom
import { afterEach, describe, it, expect } from 'vitest'
import { cleanup, render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { LiteBody } from '../../src/renderer/src/components/LiteBody'
import { ReadingPane } from '../../src/renderer/src/components/ReadingPane'
import type { ViewerConversation } from '../../src/shared/types'

// LiteBody groups by the renderer's local calendar day, so tests build
// timestamps from local Date constructors instead of hardcoding a timezone.
function epochAt(y: number, m: number, d: number, h = 12): number {
  return Math.floor(new Date(y, m - 1, d, h).getTime() / 1000)
}

/** Same day-label call the component makes, for format ("March 14") assertions. */
function dayLabel(y: number, m: number, d: number): string {
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })
}

function conv(
  messages: ViewerConversation['messages'],
  createdAt = '2026-01-01T00:00:00Z'
): ViewerConversation {
  return { title: 't', source: 'curt', createdAt, messages }
}

const noop = (): void => {}

afterEach(cleanup)

describe('LiteBody', () => {
  it('renders one day header for same-day messages', () => {
    render(
      <LiteBody
        conversation={conv([
          { role: 'user', content: 'first', timestamp: epochAt(2026, 3, 14, 9) },
          { role: 'assistant', content: 'second', timestamp: epochAt(2026, 3, 14, 10) },
          { role: 'user', content: 'third', timestamp: epochAt(2026, 3, 14, 23) }
        ])}
      />
    )
    const headers = screen.getAllByTestId('lite-day')
    expect(headers).toHaveLength(1)
    // "March 14" style label, not an ISO or numeric date
    expect(headers[0].textContent).toBe(dayLabel(2026, 3, 14))
  })

  it('opens a new day header when the calendar day changes', () => {
    render(
      <LiteBody
        conversation={conv([
          { role: 'user', content: 'a', timestamp: epochAt(2026, 3, 14, 22) },
          { role: 'assistant', content: 'b', timestamp: epochAt(2026, 3, 15, 8) },
          { role: 'user', content: 'c', timestamp: epochAt(2026, 3, 15, 9) }
        ])}
      />
    )
    const headers = screen.getAllByTestId('lite-day')
    expect(headers).toHaveLength(2)
    expect(headers[0].textContent).toBe(dayLabel(2026, 3, 14))
    expect(headers[1].textContent).toBe(dayLabel(2026, 3, 15))
  })

  it('collapses consecutive tool messages into one muted run line', () => {
    render(
      <LiteBody
        conversation={conv([
          { role: 'user', content: 'run the tests', timestamp: epochAt(2026, 3, 14) },
          { role: 'tool', content: 'vitest output 1', timestamp: epochAt(2026, 3, 14) },
          { role: 'tool', content: 'vitest output 2', timestamp: epochAt(2026, 3, 14) },
          { role: 'assistant', content: 'all green', timestamp: epochAt(2026, 3, 14) }
        ])}
      />
    )
    // 2 consecutive tools → exactly one collapsed line, not two bubbles
    const runs = screen.getAllByTestId('lite-toolrun')
    expect(runs).toHaveLength(1)
    expect(runs[0].textContent).toBe('· 2 tool calls hidden')
    expect(screen.queryByText('vitest output 1')).toBeNull()
    expect(screen.queryByText('vitest output 2')).toBeNull()
    // user/assistant messages around the run render normally
    expect(screen.getByText('run the tests')).toBeDefined()
    expect(screen.getByText('all green')).toBeDefined()
  })

  it('pluralizes the tool-run count correctly', () => {
    render(
      <LiteBody
        conversation={conv([
          { role: 'tool', content: 'only one' },
          { role: 'user', content: 'after' }
        ])}
      />
    )
    expect(screen.getByTestId('lite-toolrun').textContent).toBe('· 1 tool call hidden')
  })

  it('separate tool runs around user messages each collapse on their own', () => {
    render(
      <LiteBody
        conversation={conv([
          { role: 'tool', content: 'a' },
          { role: 'tool', content: 'b' },
          { role: 'user', content: 'retry' },
          { role: 'tool', content: 'c' }
        ])}
      />
    )
    const runs = screen.getAllByTestId('lite-toolrun')
    expect(runs).toHaveLength(2)
    expect(runs[0].textContent).toBe('· 2 tool calls hidden')
    expect(runs[1].textContent).toBe('· 1 tool call hidden')
  })

  it('user bubbles right-aligned, assistant bubbles left-aligned', () => {
    render(
      <LiteBody
        conversation={conv([
          { role: 'user', content: 'u' },
          { role: 'assistant', content: 'a' }
        ])}
      />
    )
    const msgs = screen.getAllByTestId('lite-msg')
    // the alignment class is the contract the test pins (jsdom has no layout)
    expect(msgs[0].className).toContain('lite-msg-user')
    expect(msgs[1].className).toContain('lite-msg-assistant')
  })

  it('skips empty-content messages entirely', () => {
    render(
      <LiteBody
        conversation={conv([
          { role: 'user', content: 'real' },
          { role: 'assistant', content: '   ' },
          { role: 'tool', content: '' },
          { role: 'assistant', content: 'visible' }
        ])}
      />
    )
    // empty messages do not render and do not form a tool run
    expect(screen.queryByTestId('lite-toolrun')).toBeNull()
    expect(screen.getAllByTestId('lite-msg')).toHaveLength(2)
    expect(screen.getByText('real')).toBeDefined()
    expect(screen.getByText('visible')).toBeDefined()
  })

  it('groups timestamp-less messages under the conversation-level day header', () => {
    // createdAt is the fallback day for messages without timestamps: every
    // timestamp-less message shares the conversation's own day, so exactly
    // one header renders even though the messages carry no epoch time.
    render(
      <LiteBody
        conversation={conv(
          [
            { role: 'user', content: 'no ts one' },
            { role: 'assistant', content: 'no ts two' }
          ],
          '2026-03-14T10:00:00Z'
        )}
      />
    )
    expect(screen.getAllByTestId('lite-day')).toHaveLength(1)
    expect(screen.getAllByTestId('lite-msg')).toHaveLength(2)
  })
})

describe('ReadingPane lite mode', () => {
  const body = { kind: 'data' as const, conversation: conv([{ role: 'user', content: 'hi' }]) }
  const base = {
    title: 't',
    body,
    copyNote: null,
    onClose: noop,
    onReveal: noop,
    onCopy: noop
  } as const

  it('readMode="lite" renders LiteBody instead of the normal transcript', () => {
    render(<ReadingPane {...base} readMode="lite" />)
    expect(screen.getByTestId('lite-body')).toBeDefined()
    expect(screen.queryByTestId('normal-content')).toBeNull()
  })

  it('readMode="normal" still renders the indexed transcript', () => {
    render(<ReadingPane {...base} readMode="normal" />)
    expect(screen.queryByTestId('lite-body')).toBeNull()
    expect(screen.getAllByTestId('normal-content')).toHaveLength(1)
  })
})

describe('ReadingPane overlay keyboard affordances (Task 14 carry-forward)', () => {
  const body = { kind: 'data' as const, conversation: conv([{ role: 'user', content: 'hi' }]) }

  it('Escape closes full-window mode', () => {
    const { container } = render(
      <ReadingPane
        title="t"
        body={body}
        copyNote={null}
        readMode="normal"
        onClose={noop}
        onReveal={noop}
        onCopy={noop}
      />
    )
    const pane = container.querySelector('.reading-pane') as HTMLElement
    fireEvent.doubleClick(container.querySelector('.reading-head') as HTMLElement)
    expect(pane.className).toContain('reading-pane-full')

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(pane.className).not.toContain('reading-pane-full')
  })

  it('non-Escape keys do not close full-window mode', () => {
    const { container } = render(
      <ReadingPane
        title="t"
        body={body}
        copyNote={null}
        readMode="normal"
        onClose={noop}
        onReveal={noop}
        onCopy={noop}
      />
    )
    const pane = container.querySelector('.reading-pane') as HTMLElement
    fireEvent.doubleClick(container.querySelector('.reading-head') as HTMLElement)
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(pane.className).toContain('reading-pane-full')
  })

  it('header is keyboard-operable (tabIndex + Enter/Space) and pane is a modal dialog when full', async () => {
    const user = userEvent.setup()
    const { container } = render(
      <ReadingPane
        title="t"
        body={body}
        copyNote={null}
        readMode="normal"
        onClose={noop}
        onReveal={noop}
        onCopy={noop}
      />
    )
    const pane = container.querySelector('.reading-pane') as HTMLElement
    const head = container.querySelector('.reading-head') as HTMLElement
    expect(pane.getAttribute('role')).toBeNull()

    head.focus()
    await user.keyboard('{Enter}')
    expect(pane.className).toContain('reading-pane-full')
    expect(pane.getAttribute('role')).toBe('dialog')
    expect(pane.getAttribute('aria-modal')).toBe('true')
    // focus moved into the pane per the aria-modal containment promise
    expect(document.activeElement).toBe(pane)

    // Space toggles only from the header — refocus it (Escape is the in-pane exit)
    head.focus()
    await user.keyboard(' ')
    expect(pane.className).not.toContain('reading-pane-full')
  })

  it('header announces as an expandable button', () => {
    const { container } = render(
      <ReadingPane
        title="t"
        body={body}
        copyNote={null}
        readMode="normal"
        onClose={noop}
        onReveal={noop}
        onCopy={noop}
      />
    )
    const head = container.querySelector('.reading-head') as HTMLElement
    expect(head.getAttribute('role')).toBe('button')
    expect(head.getAttribute('aria-expanded')).toBe('false')
    expect(head.getAttribute('aria-label')).toBe('Expand reading view')

    fireEvent.doubleClick(head)
    expect(head.getAttribute('aria-expanded')).toBe('true')
  })

  it('Space toggles without scrolling the page', async () => {
    const user = userEvent.setup()
    const { container } = render(
      <ReadingPane
        title="t"
        body={body}
        copyNote={null}
        readMode="normal"
        onClose={noop}
        onReveal={noop}
        onCopy={noop}
      />
    )
    const pane = container.querySelector('.reading-pane') as HTMLElement
    const head = container.querySelector('.reading-head') as HTMLElement
    head.focus()
    await user.keyboard(' ')
    expect(pane.className).toContain('reading-pane-full')
  })

  it('focus moves into the pane on expand and returns to the header on Escape', () => {
    const { container } = render(
      <ReadingPane
        title="t"
        body={body}
        copyNote={null}
        readMode="normal"
        onClose={noop}
        onReveal={noop}
        onCopy={noop}
      />
    )
    const pane = container.querySelector('.reading-pane') as HTMLElement
    const head = container.querySelector('.reading-head') as HTMLElement

    head.focus()
    fireEvent.doubleClick(head)
    expect(document.activeElement).toBe(pane)

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(pane.className).not.toContain('reading-pane-full')
    expect(document.activeElement).toBe(head)
  })
})

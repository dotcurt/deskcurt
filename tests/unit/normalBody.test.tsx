// @vitest-environment jsdom
import { afterEach, describe, it, expect } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { NormalBody } from '../../src/renderer/src/components/NormalBody'
import { ReadingPane } from '../../src/renderer/src/components/ReadingPane'
import type { ViewerConversation } from '../../src/shared/types'

// JS-time helpers so timestamp expectations follow the renderer's local-time
// formatting instead of hardcoding a timezone.
function hhmm(epochSeconds: number): string {
  const d = new Date(epochSeconds * 1000)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function conv(messages: ViewerConversation['messages']): ViewerConversation {
  return { title: 't', source: 'curt', createdAt: '2026-01-01T00:00:00Z', messages }
}

const noop = (): void => {}

afterEach(cleanup)

describe('NormalBody', () => {
  it('zero-pads the 001-based message index', () => {
    render(
      <NormalBody
        conversation={conv([
          { role: 'user', content: 'first' },
          { role: 'assistant', content: 'second' },
          { role: 'user', content: 'twelfth' }
        ])}
      />
    )
    expect(screen.getByText('[001]')).toBeDefined()
    expect(screen.getByText('[002]')).toBeDefined()
    expect(screen.getByText('[003]')).toBeDefined()
    // index is a 3-wide field, not decimal
    expect(screen.queryByText('[3]')).toBeNull()
  })

  it('colors roles: user green, assistant accent, system muted', () => {
    render(
      <NormalBody
        conversation={conv([
          { role: 'user', content: 'u' },
          { role: 'assistant', content: 'a' },
          { role: 'system', content: 's' }
        ])}
      />
    )
    const roles = screen.getAllByTestId('normal-role')
    expect(roles[0].className).toContain('normal-role-user')
    expect(roles[1].className).toContain('normal-role-assistant')
    expect(roles[2].className).toContain('normal-role-system')
  })

  it('converts epoch-seconds timestamps to HH:MM', () => {
    render(
      <NormalBody conversation={conv([{ role: 'user', content: 'x', timestamp: 1700000000 }])} />
    )
    expect(screen.getByTestId('normal-time').textContent).toBe(hhmm(1700000000))
  })

  it('omits the timestamp when the message has none', () => {
    render(<NormalBody conversation={conv([{ role: 'user', content: 'no time' }])} />)
    expect(screen.queryByTestId('normal-time')).toBeNull()
  })

  it('renders content in the pre-wrap content slot (muted + arrow for tool role)', () => {
    render(
      <NormalBody
        conversation={conv([
          { role: 'user', content: 'plain line' },
          { role: 'tool', content: 'ls -la' }
        ])}
      />
    )
    const contents = screen.getAllByTestId('normal-content')
    expect(contents).toHaveLength(2)
    // pre-wrap lives on this class in theme.css; jsdom has no stylesheet,
    // so the class hook is the contract the test pins.
    expect(contents[0].className).toContain('normal-msg-content')
    expect(contents[0].textContent).toBe('plain line')
    // tool content: muted variant + arrow result indicator
    expect(contents[1].className).toContain('normal-msg-content-tool')
    expect(contents[1].textContent).toContain('→')
    expect(contents[1].textContent).toContain('ls -la')
  })
})

describe('ReadingPane full-window expand', () => {
  const body = { kind: 'data' as const, conversation: conv([{ role: 'user', content: 'hi' }]) }

  it('double-click on the header toggles the full-window class', async () => {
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
    expect(pane.className).not.toContain('reading-pane-full')

    await user.dblClick(screen.getByText('t'))
    expect(pane.className).toContain('reading-pane-full')

    await user.dblClick(screen.getByText('t'))
    expect(pane.className).not.toContain('reading-pane-full')
  })
})

import { describe, it, expect } from 'vitest'
import { createFlightGate } from '../../src/main/ipc'

describe('createFlightGate', () => {
  it('runs when idle and resets after settle', async () => {
    const gate = createFlightGate()
    expect(gate.busy()).toBe(false)
    let released = false
    const p = gate.run(async () => {
      await new Promise((r) => setTimeout(r, 10))
      released = true
      return 'ok'
    }, () => 'busy')
    expect(gate.busy()).toBe(true)
    await expect(p).resolves.toBe('ok')
    expect(released).toBe(true)
    expect(gate.busy()).toBe(false)
  })

  it('a concurrent second call resolves immediately with the busy value, never interleaving', async () => {
    const gate = createFlightGate()
    let running = 0
    let maxConcurrent = 0
    const slow = (): Promise<string> =>
      new Promise((resolve) => {
        running++
        maxConcurrent = Math.max(maxConcurrent, running)
        setTimeout(() => {
          running--
          resolve('first')
        }, 10)
      })
    const first = gate.run(slow, () => 'busy')
    const second = gate.run(slow, () => 'busy')
    await expect(second).resolves.toBe('busy')
    await expect(first).resolves.toBe('first')
    expect(maxConcurrent).toBe(1) // fn body never overlapped
    expect(gate.busy()).toBe(false)
  })

  it('resets even when fn rejects, and accepts the next run', async () => {
    const gate = createFlightGate()
    await expect(
      gate.run(
        async () => {
          throw new Error('boom')
        },
        () => 'busy'
      )
    ).rejects.toThrow('boom')
    expect(gate.busy()).toBe(false)
    await expect(gate.run(async () => 'again', () => 'busy')).resolves.toBe('again')
  })
})

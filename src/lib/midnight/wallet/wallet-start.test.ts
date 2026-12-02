import { describe, expect, test } from 'vitest'

import { WalletStart } from '@/lib/midnight/wallet/wallet-start'

const STOPPED = 'The wallet was stopped'

/** Lets settled promises' handlers run before the next step. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

/** An open that settles only when its signal aborts. */
const untilAborted = (signal: AbortSignal): Promise<string> =>
  new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => {
      reject(signal.reason)
    })
  })

describe('WalletStart', () => {
  test.each<{
    name: string
    /** The opens the start asks for, in order, each given its signal. */
    opens: ((signal: AbortSignal) => Promise<string>)[]
    /** Whether every stop stays pending until the case releases it. */
    holdStops?: boolean
    run: (start: WalletStart<string>, seen: Seen, releaseStops: () => void) => Promise<void>
    expected: Omit<Seen, 'opens'> & { opens: number; aborted: boolean[] }
  }>([
    {
      name: 'a second call joins the start in progress',
      opens: [() => Promise.resolve('wallet')],
      run: async (start) => {
        const [first, second] = await Promise.all([start.started(), start.started()])
        expect(first).toBe('wallet')
        expect(second).toBe('wallet')
        expect(start.current()).toBeDefined()
      },
      expected: { opens: 1, aborted: [false], stopped: [], started: ['wallet'], failed: [] },
    },
    {
      name: 'a failed start is dropped and the next call starts again',
      opens: [() => Promise.reject(new Error('indexer down')), () => Promise.resolve('wallet')],
      run: async (start) => {
        await expect(start.started()).rejects.toThrow('indexer down')
        expect(start.current()).toBeUndefined()
        await expect(start.started()).resolves.toBe('wallet')
      },
      expected: {
        opens: 2,
        aborted: [false, false],
        stopped: [],
        started: ['wallet'],
        failed: ['indexer down'],
      },
    },
    {
      name: 'stop stops what was started',
      opens: [() => Promise.resolve('wallet')],
      run: async (start) => {
        await start.started()
        await start.stop()
        expect(start.current()).toBeUndefined()
      },
      expected: {
        opens: 1,
        aborted: [false],
        stopped: ['wallet'],
        started: ['wallet'],
        failed: [],
      },
    },
    {
      name: 'stop during a start aborts it and does not reject',
      opens: [untilAborted],
      run: async (start) => {
        const started = start.started()
        await settle()
        await expect(start.stop()).resolves.toBeUndefined()
        await expect(started).rejects.toThrow(STOPPED)
      },
      expected: { opens: 1, aborted: [true], stopped: [], started: [], failed: [] },
    },
    {
      name: 'stop before any start does nothing',
      opens: [],
      run: async (start) => {
        await expect(start.stop()).resolves.toBeUndefined()
        expect(start.current()).toBeUndefined()
      },
      expected: { opens: 0, aborted: [], stopped: [], started: [], failed: [] },
    },
    {
      name: 'a start after a stop waits for the stop to finish',
      opens: [() => Promise.resolve('first'), () => Promise.resolve('second')],
      holdStops: true,
      run: async (start, seen, releaseStops) => {
        await start.started()
        const stopping = start.stop()
        const restarted = start.started()
        await settle()
        expect(seen.opens).toBe(1)
        releaseStops()
        await stopping
        await expect(restarted).resolves.toBe('second')
      },
      expected: {
        opens: 2,
        aborted: [false, false],
        stopped: ['first'],
        started: ['first', 'second'],
        failed: [],
      },
    },
    {
      name: 'a stopped start reports neither success nor failure',
      opens: [
        (signal) =>
          new Promise((resolve) => {
            signal.addEventListener('abort', () => {
              resolve('late')
            })
          }),
        untilAborted,
      ],
      run: async (start) => {
        const late = start.started()
        await settle()
        await start.stop()
        await expect(late).resolves.toBe('late')
        const aborted = start.started()
        await settle()
        await start.stop()
        await expect(aborted).rejects.toThrow(STOPPED)
      },
      expected: {
        opens: 2,
        aborted: [true, true],
        stopped: ['late'],
        started: [],
        failed: [],
      },
    },
  ])('$name', async ({ opens, holdStops = false, run, expected }) => {
    const seen: Seen = { opens: 0, stopped: [], started: [], failed: [] }
    let releaseStops = (): void => undefined
    const stopsReleased = new Promise<void>((resolve) => {
      releaseStops = resolve
    })
    const signals: AbortSignal[] = []
    const start = new WalletStart<string>({
      open: (signal) => {
        const next = opens[signals.length]
        signals.push(signal)
        seen.opens = signals.length
        if (next === undefined) throw new Error('the test scripted no further open')
        return next(signal)
      },
      stop: async (wallet) => {
        seen.stopped.push(wallet)
        if (holdStops) await stopsReleased
      },
      stoppedReason: STOPPED,
      onStarted: (wallet) => {
        seen.started.push(wallet)
      },
      onFailed: (error) => {
        seen.failed.push(error instanceof Error ? error.message : 'not an error')
      },
    })
    await run(start, seen, releaseStops)
    expect(seen.opens).toBe(expected.opens)
    expect(signals.map((signal) => signal.aborted)).toEqual(expected.aborted)
    expect(seen.stopped).toEqual(expected.stopped)
    expect(seen.started).toEqual(expected.started)
    expect(seen.failed).toEqual(expected.failed)
  })
})

/** What one case's start did. */
interface Seen {
  opens: number
  stopped: string[]
  started: string[]
  failed: string[]
}

import { MidnightNetwork } from '@sig-net/midnight'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import {
  walletSyncChecksum,
  walletSyncEnvelopeSchema,
  type WalletSyncFields,
  type WalletSyncSnapshots,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-envelope'
import {
  buildWalletSyncFixture,
  type WalletSyncFixture,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-fixtures'
import {
  snapshotFacts,
  unshieldedInconsistencies,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-snapshot-facts'
import type {
  WalletSyncKey,
  WalletSyncStore,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-store'
import { MemoryWalletSyncStore } from '@/lib/midnight/wallet/sync-cache/wallet-sync-store-memory'
import {
  WALLET_SYNC_CAPTURE_ATTEMPTS,
  WALLET_SYNC_WRITE_INTERVAL_MS,
  WalletSyncWriter,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-writer'
import { mock } from '@/lib/testing/mock'
import { RecordingLogger } from '@/lib/testing/recording-logger'

let fixture: WalletSyncFixture
let header: Omit<WalletSyncFields, 'savedAt' | 'snapshots'>
let key: WalletSyncKey
/** The fixture's consistent snapshots. */
let synced: WalletSyncSnapshots
/** Consistent snapshots that differ from {@link synced}. */
let advanced: WalletSyncSnapshots
/** The fixture's history with an earlier unshielded snapshot, which disagree. */
let torn: WalletSyncSnapshots
/** The fixture's snapshots with the DUST cursor renamed, as a change of the SDK's format would. */
let unreadable: WalletSyncSnapshots

beforeAll(async () => {
  fixture = await buildWalletSyncFixture()
  const { envelope } = fixture
  header = {
    formatVersion: envelope.formatVersion,
    networkId: envelope.networkId,
    addresses: envelope.addresses,
    chainAnchor: envelope.chainAnchor,
    skipLedgerV8DustHistory: envelope.skipLedgerV8DustHistory,
  }
  key = { networkId: MidnightNetwork.Preview, unshieldedAddress: envelope.addresses.unshielded }
  synced = envelope.snapshots
  advanced = { ...synced, shielded: `${synced.shielded} ` }
  torn = { ...synced, unshielded: fixture.earlier.unshielded }
  unreadable = { ...synced, dust: synced.dust.replace('"offset":', '"cursor":') }
})

afterEach(() => {
  vi.useRealTimers()
})

/** Answers each capture with the next result in turn, repeating the last. */
function capturing(results: () => (WalletSyncSnapshots | Error)[]): {
  capture: () => Promise<WalletSyncSnapshots>
  count: () => number
} {
  let calls = 0
  return {
    capture: () => {
      const all = results()
      const result = all[Math.min(calls, all.length - 1)]
      calls += 1
      if (result === undefined) throw new Error('a capture case lists no result')
      return result instanceof Error ? Promise.reject(result) : Promise.resolve(result)
    },
    count: () => calls,
  }
}

async function storedEnvelope(store: WalletSyncStore): Promise<WalletSyncFields | undefined> {
  const text = await store.read(key)
  return text === undefined ? undefined : walletSyncEnvelopeSchema.parse(JSON.parse(text))
}

interface FlushCase {
  readonly name: string
  readonly captures: () => (WalletSyncSnapshots | Error)[]
  readonly lastWritten?: () => WalletSyncSnapshots
  /** Whether the store refuses its first write. */
  readonly storeFailsOnce?: boolean
  /** Each flush's force flag and the result it must answer. */
  readonly flushes: readonly { readonly force: boolean; readonly written: boolean }[]
  readonly captureCount: number
  readonly check: (store: WalletSyncStore, logger: RecordingLogger) => Promise<void>
}

const flushCases: FlushCase[] = [
  {
    name: 'writes a sealed state whose checksum verifies',
    captures: () => [synced],
    flushes: [{ force: false, written: true }],
    captureCount: 1,
    check: async (store, logger) => {
      const text = await store.read(key)
      if (text === undefined) throw new Error('nothing stored')
      const envelope = walletSyncEnvelopeSchema.parse(JSON.parse(text))
      expect(envelope).toMatchObject({ ...header, snapshots: synced })
      expect(new Date(envelope.savedAt).toISOString()).toBe(envelope.savedAt)
      expect(envelope.checksum).toBe(await walletSyncChecksum(envelope))
      expect(logger.lines).toEqual([])
    },
  },
  {
    name: 'does not rewrite an unchanged state',
    captures: () => [synced, synced, advanced],
    lastWritten: () => synced,
    flushes: [
      { force: false, written: false },
      { force: false, written: false },
      { force: false, written: true },
      { force: false, written: false },
    ],
    captureCount: 4,
    check: async (store) => {
      expect(await storedEnvelope(store)).toMatchObject({ snapshots: advanced })
    },
  },
  {
    name: 'a forced flush rewrites an unchanged state',
    captures: () => [synced],
    lastWritten: () => synced,
    flushes: [
      { force: false, written: false },
      { force: true, written: true },
    ],
    captureCount: 2,
    check: async (store) => {
      expect(await storedEnvelope(store)).toMatchObject({ snapshots: synced })
    },
  },
  {
    name: 'captures again when the unshielded snapshot and the history disagree',
    captures: () => [torn, synced],
    flushes: [{ force: false, written: true }],
    captureCount: 2,
    check: async (store, logger) => {
      const facts = snapshotFacts(torn)
      if ('rejection' in facts) throw new Error(facts.detail)
      expect(unshieldedInconsistencies(facts, header.addresses.unshielded)).not.toEqual([])
      expect(await storedEnvelope(store)).toMatchObject({ snapshots: synced })
      expect(logger.lines).toEqual([])
    },
  },
  {
    name: 'skips the write after three disagreeing captures and warns',
    captures: () => [synced, torn],
    flushes: [
      { force: false, written: true },
      { force: true, written: false },
    ],
    captureCount: 1 + WALLET_SYNC_CAPTURE_ATTEMPTS,
    check: async (store, logger) => {
      expect(await storedEnvelope(store)).toMatchObject({ snapshots: synced })
      expect(logger.lines).toEqual([
        {
          level: 'warn',
          message: 'wallet sync state not written: snapshots disagree',
          fields: { networkId: 'preview', count: 3 },
        },
      ])
    },
  },
  {
    name: 'a capture that fails is logged and the next flush still writes',
    captures: () => [new Error('serialise failed'), advanced],
    lastWritten: () => synced,
    flushes: [
      { force: false, written: false },
      { force: false, written: true },
    ],
    captureCount: 2,
    check: async (store, logger) => {
      expect(await storedEnvelope(store)).toMatchObject({ snapshots: advanced })
      expect(logger.lines).toEqual([
        {
          level: 'warn',
          message: 'wallet sync state write failed',
          fields: { networkId: 'preview', err: new Error('serialise failed') },
        },
      ])
    },
  },
  {
    name: 'a store that fails is logged and the next flush still writes',
    captures: () => [synced],
    storeFailsOnce: true,
    flushes: [
      { force: false, written: false },
      { force: false, written: true },
    ],
    captureCount: 2,
    check: async (store, logger) => {
      expect(await storedEnvelope(store)).toMatchObject({ snapshots: synced })
      expect(logger.lines).toEqual([
        {
          level: 'warn',
          message: 'wallet sync state write failed',
          fields: { networkId: 'preview', err: new Error('Error') },
        },
      ])
    },
  },
  {
    name: 'warns and writes nothing when the captured snapshots cannot be read',
    captures: () => [unreadable],
    flushes: [{ force: true, written: false }],
    captureCount: 1,
    check: async (store, logger) => {
      expect(await store.read(key)).toBeUndefined()
      expect(logger.lines).toEqual([
        {
          level: 'warn',
          message: 'wallet sync state not written',
          fields: { networkId: 'preview', err: new Error(refusalDetail(unreadable)) },
        },
      ])
    },
  },
  {
    name: 'keeps the last readable state when a later capture cannot be read',
    captures: () => [synced, unreadable],
    flushes: [
      { force: false, written: true },
      { force: true, written: false },
    ],
    captureCount: 2,
    check: async (store, logger) => {
      expect(await storedEnvelope(store)).toMatchObject({ snapshots: synced })
      expect(logger.lines).toEqual([
        {
          level: 'warn',
          message: 'wallet sync state not written',
          fields: { networkId: 'preview', err: new Error(refusalDetail(unreadable)) },
        },
      ])
    },
  },
]

function refusalDetail(snapshots: WalletSyncSnapshots): string {
  const facts = snapshotFacts(snapshots)
  if (!('rejection' in facts)) throw new Error('the snapshots are readable')
  return facts.detail
}

describe('WalletSyncWriter.flush', () => {
  test.each(flushCases)('$name', async (c) => {
    const memory = new MemoryWalletSyncStore()
    let refused = false
    const store = c.storeFailsOnce
      ? mock<WalletSyncStore>('store', {
          read: (k) => memory.read(k),
          write: (k, text) => {
            if (refused) return memory.write(k, text)
            refused = true
            return Promise.reject(new Error('disk full'))
          },
        })
      : memory
    const logger = new RecordingLogger()
    const { capture, count } = capturing(c.captures)
    const writer = new WalletSyncWriter(store, key, header, capture, logger, c.lastWritten?.())
    for (const flush of c.flushes) {
      await expect(writer.flush(flush.force)).resolves.toBe(flush.written)
    }
    expect(count()).toBe(c.captureCount)
    await c.check(store, logger)
  })

  test('a failed write logs the kind of the error and none of its text', async () => {
    const text = JSON.stringify(fixture.envelope)
    const store = mock<WalletSyncStore>('store', {
      write: () =>
        Promise.reject(
          new Error(`Failed query: insert into wallet_sync_state\nparams: ${text}`, {
            cause: Object.assign(new Error(`row too large: ${text}`), { code: '54000' }),
          }),
        ),
    })
    const logger = new RecordingLogger()
    const writer = new WalletSyncWriter(store, key, header, () => Promise.resolve(synced), logger)
    await expect(writer.flush(true)).resolves.toBe(false)

    expect(logger.lines).toEqual([
      {
        level: 'warn',
        message: 'wallet sync state write failed',
        fields: { networkId: 'preview', err: new Error('Error caused by Error [54000]') },
      },
    ])
    const err = logger.lines[0]?.fields.err
    expect(err?.cause).toBeUndefined()
    expect(sharesRun(err?.message ?? '', text, 16)).toBe(false)
  })

  test('runs one capture at a time when flushes overlap', async () => {
    let running = 0
    let mostRunning = 0
    let calls = 0
    const capture = async (): Promise<WalletSyncSnapshots> => {
      calls += 1
      running += 1
      mostRunning = Math.max(mostRunning, running)
      await new Promise((resolve) => setTimeout(resolve, 0))
      running -= 1
      return synced
    }
    const store = new MemoryWalletSyncStore()
    const writer = new WalletSyncWriter(store, key, header, capture, new RecordingLogger())
    await expect(
      Promise.all([writer.flush(true), writer.flush(true), writer.flush(true)]),
    ).resolves.toEqual([true, true, true])
    expect(calls).toBe(3)
    expect(mostRunning).toBe(1)
    expect(await storedEnvelope(store)).toMatchObject({ snapshots: synced })
  })
})

interface IntervalCase {
  readonly name: string
  readonly run: () => Promise<void>
}

const intervalCases: IntervalCase[] = [
  {
    name: 'writes on the interval and not while a write is in progress',
    run: async () => {
      vi.useFakeTimers()
      const store = new MemoryWalletSyncStore()
      let release: () => void = () => undefined
      let calls = 0
      const capture = async (): Promise<WalletSyncSnapshots> => {
        calls += 1
        if (calls === 2) await new Promise<void>((resolve) => (release = resolve))
        return calls === 1 ? synced : advanced
      }
      const writer = new WalletSyncWriter(store, key, header, capture, new RecordingLogger())
      writer.start()
      await vi.advanceTimersByTimeAsync(WALLET_SYNC_WRITE_INTERVAL_MS - 1)
      expect(calls).toBe(0)
      await vi.advanceTimersByTimeAsync(1)
      expect(calls).toBe(1)
      // The checksum is Web Crypto work, which settles outside the fake clock.
      await vi.waitFor(async () => {
        expect(await storedEnvelope(store)).toMatchObject({ snapshots: synced })
      })
      await vi.advanceTimersByTimeAsync(WALLET_SYNC_WRITE_INTERVAL_MS)
      expect(calls).toBe(2)
      await vi.advanceTimersByTimeAsync(3 * WALLET_SYNC_WRITE_INTERVAL_MS)
      expect(calls).toBe(2)
      release()
      await vi.waitFor(async () => {
        expect(await storedEnvelope(store)).toMatchObject({ snapshots: advanced })
      })
      await vi.advanceTimersByTimeAsync(WALLET_SYNC_WRITE_INTERVAL_MS)
      expect(calls).toBe(3)
      await writer.stop()
    },
  },
  {
    name: 'stop flushes once more and ends the interval',
    run: async () => {
      vi.useFakeTimers()
      const store = new MemoryWalletSyncStore()
      let current = synced
      let calls = 0
      const capture = (): Promise<WalletSyncSnapshots> => {
        calls += 1
        return Promise.resolve(current)
      }
      const writer = new WalletSyncWriter(
        store,
        key,
        header,
        capture,
        new RecordingLogger(),
        synced,
      )
      writer.start()
      await vi.advanceTimersByTimeAsync(WALLET_SYNC_WRITE_INTERVAL_MS)
      expect(calls).toBe(1)
      expect(await store.read(key)).toBeUndefined()
      current = advanced
      await writer.stop()
      expect(calls).toBe(2)
      expect(await storedEnvelope(store)).toMatchObject({ snapshots: advanced })
      await vi.advanceTimersByTimeAsync(5 * WALLET_SYNC_WRITE_INTERVAL_MS)
      expect(calls).toBe(2)
      expect(vi.getTimerCount()).toBe(0)
    },
  },
  {
    name: 'cancel stops the interval and writes nothing',
    run: async () => {
      vi.useFakeTimers()
      const store = new MemoryWalletSyncStore()
      const { capture, count } = capturing(() => [synced])
      const writer = new WalletSyncWriter(store, key, header, capture, new RecordingLogger())
      writer.start()
      await writer.cancel()
      expect(vi.getTimerCount()).toBe(0)
      writer.start()
      await vi.advanceTimersByTimeAsync(5 * WALLET_SYNC_WRITE_INTERVAL_MS)
      await expect(writer.flush(true)).resolves.toBe(false)
      await writer.stop()
      expect(vi.getTimerCount()).toBe(0)
      expect(count()).toBe(0)
      expect(await store.read(key)).toBeUndefined()
    },
  },
  {
    name: 'cancel waits for a write in progress',
    run: async () => {
      const store = new MemoryWalletSyncStore()
      let release: () => void = () => undefined
      let calls = 0
      const capture = async (): Promise<WalletSyncSnapshots> => {
        calls += 1
        await new Promise<void>((resolve) => (release = resolve))
        return synced
      }
      const writer = new WalletSyncWriter(store, key, header, capture, new RecordingLogger())
      const writing = writer.flush(false)
      const queued = writer.flush(true)
      await vi.waitFor(() => {
        expect(calls).toBe(1)
      })
      let cancelled = false
      const cancelling = writer.cancel().then(() => {
        cancelled = true
      })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(cancelled).toBe(false)
      release()
      await cancelling
      await expect(writing).resolves.toBe(true)
      await expect(queued).resolves.toBe(false)
      expect(calls).toBe(1)
      expect(await storedEnvelope(store)).toMatchObject({ snapshots: synced })
    },
  },
]

describe('WalletSyncWriter interval', () => {
  test.each(intervalCases)('$name', async (c) => {
    await c.run()
  })
})

/** Whether `text` holds a run of `length` characters that `source` holds too. */
function sharesRun(text: string, source: string, length: number): boolean {
  for (let start = 0; start + length <= text.length; start += 1) {
    if (source.includes(text.slice(start, start + length))) return true
  }
  return false
}

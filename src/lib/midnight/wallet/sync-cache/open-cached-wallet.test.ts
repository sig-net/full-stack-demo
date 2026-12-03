import type { FacadeState } from '@midnightntwrk/wallet-sdk-facade'
import { MidnightNetwork } from '@sig-net/midnight'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { z } from 'zod'

import {
  SYNC_BATCH_SIZES,
  type WalletFacade,
  type WalletHistoryStorage,
} from '@/lib/midnight/wallet/seed-wallet-facade'
import {
  type CachedWalletSeams,
  openCachedWallet,
  type OpenCachedWalletParams,
  type OpenedCachedWallet,
} from '@/lib/midnight/wallet/sync-cache/open-cached-wallet'
import type { ChainTip, WalletSyncChain } from '@/lib/midnight/wallet/sync-cache/wallet-sync-chain'
import {
  sealWalletSyncEnvelope,
  walletSyncEnvelopeSchema,
  type WalletSyncEnvelope,
  type WalletSyncRejection,
  type WalletSyncSnapshots,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-envelope'
import {
  buildWalletSyncFixture,
  WALLET_SYNC_FIXTURE_CHAIN,
  WALLET_SYNC_FIXTURE_CONFIG,
  type WalletSyncFixture,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-fixtures'
import type {
  WalletSyncKey,
  WalletSyncStore,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-store'
import { MemoryWalletSyncStore } from '@/lib/midnight/wallet/sync-cache/wallet-sync-store-memory'
import { WALLET_SYNC_WRITE_INTERVAL_MS } from '@/lib/midnight/wallet/sync-cache/wallet-sync-writer'
import type { WalletSyncProgress } from '@/lib/midnight/wallet/wallet-sync-progress'
import { mock } from '@/lib/testing/mock'
import { RecordingLogger } from '@/lib/testing/recording-logger'

const NETWORK = MidnightNetwork.Preview

/** The fixture chain, which also answers its tip block at the tip's height, where a state written under it is anchored. */
const CHAIN: WalletSyncChain = {
  ...WALLET_SYNC_FIXTURE_CHAIN,
  readBlock: (height) =>
    height === 150
      ? Promise.resolve({ height, hash: 'tip' })
      : WALLET_SYNC_FIXTURE_CHAIN.readBlock(height),
}

/** {@link CHAIN} with another block where the fixture's state is anchored. */
const OTHER_CHAIN: WalletSyncChain = {
  ...CHAIN,
  readBlock: (height) =>
    height === 100 ? Promise.resolve({ height, hash: 'cc' }) : CHAIN.readBlock(height),
}

/** A chain whose latest block is its genesis block. */
const GENESIS_ONLY_CHAIN: WalletSyncChain = {
  ...CHAIN,
  readBlock: (height) =>
    height === undefined ? Promise.resolve({ height: 0, hash: 'aa' }) : CHAIN.readBlock(height),
}

const UNREADABLE_CHAIN_ERROR = new Error('the indexer cannot be reached')

const UNREADABLE_CHAIN: WalletSyncChain = {
  ...CHAIN,
  readTip: () => Promise.reject(UNREADABLE_CHAIN_ERROR),
}

const UNREADABLE_BLOCK_CHAIN: WalletSyncChain = {
  ...CHAIN,
  readBlock: () => Promise.reject(UNREADABLE_CHAIN_ERROR),
}

/** A chain whose reads settle only when the signal they were given aborts, with that signal's reason. */
function chainEndedByAbort(): {
  readonly chain: WalletSyncChain
  /** How many reads were made. */
  readonly reads: () => number
  /** How many reads their signal has ended. */
  readonly ended: () => number
} {
  let reads = 0
  let ended = 0
  const read = <Answer>(signal: AbortSignal | undefined): Promise<Answer> => {
    reads += 1
    return new Promise<Answer>((_resolve, reject) => {
      signal?.addEventListener('abort', () => {
        ended += 1
        reject(signal.reason)
      })
    })
  }
  return {
    chain: {
      readBlock: (_height, signal) => read(signal),
      readTip: (signal) => read<ChainTip>(signal),
    },
    reads: () => reads,
    ended: () => ended,
  }
}

const progressOf = <Progress extends object>(fields: Partial<Progress>): Progress =>
  mock<Progress>('SyncProgress', fields)

/** A facade state with the shielded wallet synced, the unshielded one connecting and DUST half way. */
const SYNCING_STATE = mock<FacadeState>('FacadeState', {
  shielded: mock<FacadeState['shielded']>('ShieldedWalletState', {
    progress: progressOf<FacadeState['shielded']['progress']>({
      appliedIndex: 9n,
      highestRelevantWalletIndex: 9n,
      isStrictlyComplete: () => true,
    }),
  }),
  unshielded: mock<FacadeState['unshielded']>('UnshieldedWalletState', {
    progress: progressOf<FacadeState['unshielded']['progress']>({
      appliedId: 0n,
      highestTransactionId: 0n,
      isStrictlyComplete: () => false,
    }),
  }),
  dust: mock<FacadeState['dust']>('DustWalletState', {
    progress: progressOf<FacadeState['dust']['progress']>({
      appliedIndex: 4n,
      highestRelevantWalletIndex: 8n,
      isStrictlyComplete: () => false,
    }),
  }),
})

const SYNCING_PROGRESS: WalletSyncProgress = {
  shielded: { applied: 9n, head: 9n, synced: true },
  unshielded: { applied: 0n, head: 0n, synced: false },
  dust: { applied: 4n, head: 8n, synced: false },
}

/** The stream of a facade's states. */
type FacadeStates = ReturnType<WalletFacade['state']>

/** How one case's facade double behaves. */
interface FacadeScript {
  readonly start?: () => Promise<void>
  readonly waitForSyncedState?: () => Promise<FacadeState>
  readonly stop?: () => Promise<void>
  /** The states a subscriber receives at once. */
  readonly states?: readonly FacadeState[]
}

/** What one case hands `openCachedWallet`, and what the doubles saw. */
interface Harness {
  /** The store's content, read without the faults of {@link Harness.open}'s store. */
  readonly memory: MemoryWalletSyncStore
  readonly logger: RecordingLogger
  readonly facade: WalletFacade
  /** `facade started`, `write` and `facade stopped`, in the order they happened. */
  readonly events: string[]
  /** How often the store was read by the open. */
  storeReads: number
  /** Each `initialise` call: what it was given, and what the store held then. */
  readonly initialised: {
    readonly saved: Parameters<CachedWalletSeams['initialise']>[3]
    readonly stored: string | undefined
  }[]
  /** Each `capture` call. */
  readonly captured: { readonly facade: WalletFacade; readonly history: WalletHistoryStorage }[]
  /** The snapshots the next capture answers. */
  snapshots: WalletSyncSnapshots
  /** Emits a state to the facade's live subscribers. */
  emit(state: FacadeState): void
  open(overrides?: Partial<OpenCachedWalletParams>): Promise<OpenedCachedWallet>
}

const lifecycleRecordsSchema = z.looseObject({
  records: z.tuple([z.looseObject({ tx: z.string().min(64) })]),
})

/** The lifecycle records of one transaction, with that transaction wrapped in an object the SDK's parser refuses. */
function wrappedLifecycleTransaction(snapshot: string): {
  readonly transaction: string
  readonly snapshot: string
} {
  const parsed = lifecycleRecordsSchema.parse(JSON.parse(snapshot))
  const [record] = parsed.records
  return {
    transaction: record.tx,
    snapshot: JSON.stringify({ ...parsed, records: [{ ...record, tx: { wrapped: record.tx } }] }),
  }
}

let fixture: WalletSyncFixture
let key: WalletSyncKey
const opened: OpenedCachedWallet[] = []

beforeAll(async () => {
  fixture = await buildWalletSyncFixture()
  key = { networkId: NETWORK, unshieldedAddress: fixture.identity.addresses.unshielded }
})

afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(opened.splice(0).map((wallet) => wallet.stop()))
})

function harness(
  options: {
    readonly memory?: MemoryWalletSyncStore
    readonly facade?: FacadeScript
    readonly faults?: { readonly read?: Error; readonly remove?: Error }
    /** Answers the store's read in place of the memory store. */
    readonly read?: () => Promise<string | undefined>
  } = {},
): Harness {
  const memory = options.memory ?? new MemoryWalletSyncStore()
  const logger = new RecordingLogger()
  const events: string[] = []
  const script = options.facade ?? {}
  const listeners = new Set<(state: FacadeState) => void>()
  const observable = mock<FacadeStates>('FacadeStates', {
    subscribe: (next?: ((state: FacadeState) => void) | { readonly next?: unknown } | null) => {
      if (typeof next !== 'function') throw new Error('the double takes a next function')
      listeners.add(next)
      for (const state of script.states ?? []) next(state)
      return mock<ReturnType<FacadeStates['subscribe']>>('Subscription', {
        unsubscribe: () => {
          listeners.delete(next)
        },
      })
    },
  })
  const facade = mock<WalletFacade>('WalletFacade', {
    start: async () => {
      events.push('facade started')
      await script.start?.()
    },
    state: () => observable,
    waitForSyncedState:
      script.waitForSyncedState ?? (() => Promise.resolve(mock<FacadeState>('FacadeState'))),
    stop: async () => {
      events.push('facade stopped')
      await script.stop?.()
    },
  })
  const store: WalletSyncStore = {
    read: (at) => {
      result.storeReads += 1
      if (options.read !== undefined) return options.read()
      return options.faults?.read === undefined
        ? memory.read(at)
        : Promise.reject(options.faults.read)
    },
    write: async (at, text) => {
      await memory.write(at, text)
      events.push('write')
    },
    remove: (at) =>
      options.faults?.remove === undefined
        ? memory.remove(at)
        : Promise.reject(options.faults.remove),
  }
  const result: Harness = {
    memory,
    logger,
    facade,
    events,
    storeReads: 0,
    initialised: [],
    captured: [],
    snapshots: fixture.envelope.snapshots,
    emit: (state) => {
      for (const listener of listeners) listener(state)
    },
    open: async (overrides = {}) => {
      const wallet = await openCachedWallet(
        {
          keys: fixture.keys,
          config: WALLET_SYNC_FIXTURE_CONFIG,
          syncBatchSize: SYNC_BATCH_SIZES.server,
          store,
          chain: CHAIN,
          logger,
          ...overrides,
        },
        {
          initialise: async (_keys, _config, _syncBatchSize, saved) => {
            result.initialised.push({ saved, stored: await memory.read(key) })
            return facade
          },
          capture: (capturedFacade, history) => {
            result.captured.push({ facade: capturedFacade, history })
            return Promise.resolve(result.snapshots)
          },
        },
      )
      opened.push(wallet)
      return wallet
    },
  }
  return result
}

/** The envelope the store holds, parsed. */
async function storedEnvelope(memory: MemoryWalletSyncStore): Promise<WalletSyncEnvelope> {
  const text = await memory.read(key)
  if (text === undefined) throw new Error('the store holds no state')
  return walletSyncEnvelopeSchema.parse(JSON.parse(text))
}

/** A store holding `text` for the fixture wallet. */
async function storeHolding(text: string): Promise<MemoryWalletSyncStore> {
  const memory = new MemoryWalletSyncStore()
  await memory.write(key, text)
  return memory
}

/** Lets pending promise handlers run. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

test('a first open syncs from scratch and writes a state on sync completion', async () => {
  const subject = harness()
  const wallet = await subject.open()

  expect(wallet.facade).toBe(subject.facade)
  expect(subject.initialised).toHaveLength(1)
  const saved = subject.initialised[0]?.saved
  if (saved === undefined || !('history' in saved)) throw new Error('not started from scratch')
  expect(subject.captured).toEqual([{ facade: subject.facade, history: saved.history }])
  expect(subject.events).toEqual(['facade started', 'write'])
  expect(await storedEnvelope(subject.memory)).toMatchObject({
    networkId: NETWORK,
    addresses: fixture.identity.addresses,
    chainAnchor: { genesisHash: 'aa', seenBlock: { height: 150, hash: 'tip' } },
    skipLedgerV8DustHistory: true,
    snapshots: fixture.envelope.snapshots,
  })
  expect(subject.logger.lines).toEqual([])
})

test('a second open restores the state the first wrote', async () => {
  const first = harness()
  await first.open()
  const written = await storedEnvelope(first.memory)
  const second = harness({ memory: first.memory })
  await second.open()

  const saved = second.initialised[0]?.saved
  if (saved === undefined || !('restored' in saved)) throw new Error('not restored')
  expect(saved.restored.snapshots).toEqual(fixture.envelope.snapshots)
  expect(saved.restored.savedAt).toBe(written.savedAt)
  expect(second.logger.lines).toEqual([
    { level: 'info', message: 'wallet sync state restored', fields: { networkId: NETWORK } },
  ])
})

test('captures a restored wallet through the restored history', async () => {
  const subject = harness({ memory: await storeHolding(JSON.stringify(fixture.envelope)) })
  await subject.open()

  const saved = subject.initialised[0]?.saved
  if (saved === undefined || !('restored' in saved)) throw new Error('not restored')
  expect(subject.captured).toHaveLength(1)
  expect(subject.captured[0]?.facade).toBe(subject.facade)
  expect(subject.captured[0]?.history).toBe(saved.restored.history)
})

describe('a refused state', () => {
  test.each<{
    name: string
    text: () => Promise<string>
    chain: WalletSyncChain
    outcome: WalletSyncRejection
  }>([
    {
      name: 'an unparseable state is removed and the wallet syncs from scratch',
      text: () => Promise.resolve('not json'),
      chain: CHAIN,
      outcome: 'unparseable',
    },
    {
      name: 'a state with a wrong checksum is removed and the wallet syncs from scratch',
      text: () =>
        Promise.resolve(JSON.stringify({ ...fixture.envelope, checksum: '0'.repeat(64) })),
      chain: CHAIN,
      outcome: 'checksum-mismatch',
    },
    {
      name: "another seed's state is removed and the wallet syncs from scratch",
      text: async () =>
        JSON.stringify(
          await sealWalletSyncEnvelope({
            ...fixture.envelope,
            addresses: fixture.other.identity.addresses,
            snapshots: fixture.other.snapshots,
          }),
        ),
      chain: CHAIN,
      outcome: 'identity-mismatch',
    },
    {
      name: 'a state of another chain is removed and the wallet syncs from scratch',
      text: () => Promise.resolve(JSON.stringify(fixture.envelope)),
      chain: OTHER_CHAIN,
      outcome: 'chain-mismatch',
    },
  ])('$name', async ({ text, chain, outcome }) => {
    const subject = harness({ memory: await storeHolding(await text()) })
    await subject.open({ chain })

    expect(subject.initialised).toHaveLength(1)
    expect(subject.initialised[0]?.stored).toBeUndefined()
    expect(subject.initialised[0]?.saved).toHaveProperty('history')
    expect(subject.logger.lines).toEqual([
      {
        level: 'warn',
        message: 'wallet sync state refused',
        fields: { networkId: NETWORK, outcome, err: expect.any(Error) },
      },
    ])
  })
})

test('a chain that cannot be read fails the open and leaves the state', async () => {
  const text = JSON.stringify(fixture.envelope)
  const subject = harness({ memory: await storeHolding(text) })

  await expect(subject.open({ chain: UNREADABLE_CHAIN })).rejects.toBe(UNREADABLE_CHAIN_ERROR)
  expect(await subject.memory.read(key)).toBe(text)
  expect(subject.initialised).toEqual([])
  expect(subject.logger.lines).toEqual([])
})

test('no writer runs when the chain has no block past genesis', async () => {
  const subject = harness()
  const wallet = await subject.open({ chain: GENESIS_ONLY_CHAIN })
  await wallet.stop()

  expect(subject.events).toEqual(['facade started', 'facade stopped'])
  expect(subject.captured).toEqual([])
  expect(await subject.memory.read(key)).toBeUndefined()
  expect(subject.logger.lines).toEqual([
    {
      level: 'info',
      message: 'wallet sync state not kept: no block past genesis',
      fields: { networkId: NETWORK },
    },
  ])
})

test('a store that cannot be read is logged and the wallet syncs from scratch', async () => {
  const unreadable = new Error('the store is down')
  const subject = harness({ faults: { read: unreadable } })
  await subject.open()

  expect(subject.initialised[0]?.saved).toHaveProperty('history')
  expect(subject.logger.lines).toEqual([
    {
      level: 'warn',
      message: 'wallet sync state not read',
      fields: { networkId: NETWORK, err: new Error('Error') },
    },
  ])
})

test('a refused state that cannot be removed is logged and the wallet still opens', async () => {
  const stuck = new Error('the store refuses the removal')
  const subject = harness({ memory: await storeHolding('not json'), faults: { remove: stuck } })
  const wallet = await subject.open()

  expect(wallet.facade).toBe(subject.facade)
  expect(subject.initialised[0]?.saved).toHaveProperty('history')
  expect(subject.logger.lines).toEqual([
    {
      level: 'warn',
      message: 'wallet sync state refused',
      fields: { networkId: NETWORK, outcome: 'unparseable', err: expect.any(Error) },
    },
    {
      level: 'warn',
      message: 'wallet sync state not removed',
      fields: { networkId: NETWORK, err: new Error('Error') },
    },
  ])
})

describe('a store failure whose text holds the unshielded address', () => {
  test.each<{
    name: string
    held: string | undefined
    fault: 'read' | 'remove'
    message: string
  }>([
    {
      name: 'a failed read logs the kind of the error and none of its text',
      held: undefined,
      fault: 'read',
      message: 'wallet sync state not read',
    },
    {
      name: 'a failed removal logs the kind of the error and none of its text',
      held: 'not json',
      fault: 'remove',
      message: 'wallet sync state not removed',
    },
  ])('$name', async ({ held, fault, message }) => {
    const address = fixture.identity.addresses.unshielded
    const failure = new Error(`Failed query: select from wallet_sync_state\nparams: ${address}`, {
      cause: Object.assign(new Error(`no connection for ${address}`), { code: 'ECONNREFUSED' }),
    })
    const subject = harness({
      memory: held === undefined ? undefined : await storeHolding(held),
      faults: { [fault]: failure },
    })
    await subject.open()

    const line = subject.logger.lines.find((logged) => logged.message === message)
    expect(line).toEqual({
      level: 'warn',
      message,
      fields: { networkId: NETWORK, err: new Error('Error caused by Error [ECONNREFUSED]') },
    })
    expect(line?.fields.err?.cause).toBeUndefined()
    expect(sharesRun(line?.fields.err?.message ?? '', address, 16)).toBe(false)
  })
})

test('reports sync progress while the facade syncs', async () => {
  const subject = harness({ facade: { states: [SYNCING_STATE] } })
  const reported: WalletSyncProgress[] = []
  await subject.open({ onProgress: (progress) => reported.push(progress) })
  subject.emit(SYNCING_STATE)

  expect(reported).toEqual([SYNCING_PROGRESS])
})

test('a chain that cannot be read fails an open that has no saved state', async () => {
  const subject = harness()

  await expect(subject.open({ chain: UNREADABLE_BLOCK_CHAIN })).rejects.toBe(UNREADABLE_CHAIN_ERROR)
  expect(subject.initialised).toEqual([])
  expect(subject.logger.lines).toEqual([])
})

test("a refused snapshot's transaction never reaches the log", async () => {
  const { transaction, snapshot } = wrappedLifecycleTransaction(
    fixture.withLifecycleRecord.snapshots.transactionLifecycle,
  )
  const envelope = await sealWalletSyncEnvelope({
    ...fixture.withLifecycleRecord,
    snapshots: { ...fixture.withLifecycleRecord.snapshots, transactionLifecycle: snapshot },
  })
  const text = JSON.stringify(envelope)
  expect(text).toContain(transaction)
  const subject = harness({ memory: await storeHolding(text) })
  await subject.open()

  expect(subject.logger.lines).toEqual([
    {
      level: 'warn',
      message: 'wallet sync state refused',
      fields: { networkId: NETWORK, outcome: 'snapshot-unreadable', err: expect.any(Error) },
    },
  ])
  const message = subject.logger.lines[0]?.fields.err?.message ?? ''
  expect(message).toMatch(/^the transaction lifecycle snapshot cannot be restored: [\w@/.-]+$/)
  expect(message).not.toContain(transaction)
  expect(message).not.toContain(transaction.slice(0, 32))
})

describe('a start that fails', () => {
  const failure = new Error('indexer down')

  test('a start that fails stops the facade and rejects', async () => {
    const subject = harness({ facade: { start: () => Promise.reject(failure) } })

    await expect(subject.open()).rejects.toBe(failure)
    expect(subject.events.filter((event) => event === 'facade stopped')).toHaveLength(1)
    expect(subject.events.at(-1)).toBe('facade stopped')
  })

  test('a start that fails writes no state', async () => {
    const subject = harness({ facade: { start: () => Promise.reject(failure) } })

    await expect(subject.open()).rejects.toBe(failure)
    expect(subject.captured).toEqual([])
    expect(await subject.memory.read(key)).toBeUndefined()
  })
})

describe('an abort', () => {
  const reason = new Error('the wallet was disconnected')
  const never = <Answer>(): Promise<Answer> => new Promise<Answer>(() => undefined)

  test('an abort before the open reads nothing and builds no facade', async () => {
    const subject = harness()
    const controller = new AbortController()
    controller.abort(reason)

    await expect(subject.open({ signal: controller.signal })).rejects.toBe(reason)
    expect(subject.storeReads).toBe(0)
    expect(subject.initialised).toEqual([])
    expect(subject.events).toEqual([])
    expect(subject.logger.lines).toEqual([])
  })

  test('an abort during the store read rejects without waiting for it', async () => {
    const subject = harness({ read: never })
    const controller = new AbortController()
    const rejected = expect(subject.open({ signal: controller.signal })).rejects.toBe(reason)
    await settle()
    expect(subject.storeReads).toBe(1)
    controller.abort(reason)
    await rejected

    expect(subject.initialised).toEqual([])
    expect(subject.logger.lines).toEqual([])
  })

  test('an abort during the validation reaches the chain read', async () => {
    const text = JSON.stringify(fixture.envelope)
    const subject = harness({ memory: await storeHolding(text) })
    const chain = chainEndedByAbort()
    const controller = new AbortController()
    const rejected = expect(
      subject.open({ chain: chain.chain, signal: controller.signal }),
    ).rejects.toBe(reason)
    await vi.waitFor(() => {
      expect(chain.reads()).toBeGreaterThan(0)
    })
    expect(chain.ended()).toBe(0)
    controller.abort(reason)
    await rejected
    await settle()

    expect(chain.ended()).toBe(chain.reads())
    expect(await subject.memory.read(key)).toBe(text)
    expect(subject.initialised).toEqual([])
    expect(subject.logger.lines).toEqual([])
  })

  test('an abort during the validation logs no refusal and keeps the state', async () => {
    const text = JSON.stringify(fixture.envelope)
    const subject = harness({ memory: await storeHolding(text) })
    let reads = 0
    let release = (): void => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const chain: WalletSyncChain = {
      ...OTHER_CHAIN,
      readBlock: async (height) => {
        reads += 1
        await held
        return OTHER_CHAIN.readBlock(height)
      },
    }
    const controller = new AbortController()
    const rejected = expect(subject.open({ chain, signal: controller.signal })).rejects.toBe(reason)
    await vi.waitFor(() => {
      expect(reads).toBeGreaterThan(0)
    })
    controller.abort(reason)
    await rejected
    release()
    await settle()

    expect(await subject.memory.read(key)).toBe(text)
    expect(subject.logger.lines).toEqual([])
  })

  test('an abort during the anchor read reaches the chain read', async () => {
    const subject = harness()
    const chain = chainEndedByAbort()
    const controller = new AbortController()
    const rejected = expect(
      subject.open({ chain: chain.chain, signal: controller.signal }),
    ).rejects.toBe(reason)
    await vi.waitFor(() => {
      expect(chain.reads()).toBe(2)
    })
    expect(chain.ended()).toBe(0)
    controller.abort(reason)
    await rejected

    expect(chain.ended()).toBe(2)
    expect(subject.initialised).toEqual([])
    expect(subject.logger.lines).toEqual([])
  })

  test('an abort during the start starts no writer', async () => {
    vi.useFakeTimers()
    let release = (): void => undefined
    const starting = new Promise<void>((resolve) => {
      release = resolve
    })
    const subject = harness({ facade: { start: () => starting, waitForSyncedState: never } })
    const reported: WalletSyncProgress[] = []
    const controller = new AbortController()
    const rejected = expect(
      subject.open({
        signal: controller.signal,
        onProgress: (progress) => reported.push(progress),
      }),
    ).rejects.toBe(reason)
    await vi.waitFor(() => {
      expect(subject.events).toEqual(['facade started'])
    })
    controller.abort(reason)
    await rejected
    release()
    await vi.advanceTimersByTimeAsync(2 * WALLET_SYNC_WRITE_INTERVAL_MS)
    subject.emit(SYNCING_STATE)

    expect(subject.events).toEqual(['facade started', 'facade stopped'])
    expect(subject.captured).toEqual([])
    expect(reported).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  describe('during the sync', () => {
    const aborting = async (): Promise<Harness> => {
      const subject = harness({ facade: { waitForSyncedState: never } })
      const controller = new AbortController()
      const rejected = expect(subject.open({ signal: controller.signal })).rejects.toBe(reason)
      await settle()
      controller.abort(reason)
      await rejected
      return subject
    }

    test('an abort during the sync stops the facade and rejects', async () => {
      const subject = await aborting()

      expect(subject.events).toEqual(['facade started', 'facade stopped'])
    })

    test('an abort during the sync writes no state', async () => {
      const subject = await aborting()

      expect(subject.captured).toEqual([])
      expect(await subject.memory.read(key)).toBeUndefined()
    })
  })
})

test("stop resolves and logs when the facade's stop rejects", async () => {
  const failure = new Error('the facade is already closed')
  const subject = harness({ facade: { stop: () => Promise.reject(failure) } })
  const wallet = await subject.open()

  await expect(wallet.stop()).resolves.toBeUndefined()
  expect(subject.events.at(-1)).toBe('facade stopped')
  expect(subject.logger.lines).toEqual([
    {
      level: 'warn',
      message: 'wallet facade stop failed',
      fields: { networkId: NETWORK, err: failure },
    },
  ])
})

test('stop writes the state once more and then stops the facade', async () => {
  const subject = harness()
  const wallet = await subject.open()
  const advanced = { ...subject.snapshots, shielded: `${subject.snapshots.shielded} ` }
  subject.snapshots = advanced
  subject.events.length = 0
  await Promise.all([wallet.stop(), wallet.stop()])

  expect(subject.events).toEqual(['write', 'facade stopped'])
  expect((await storedEnvelope(subject.memory)).snapshots).toEqual(advanced)
})

/** Whether `text` holds a run of `length` characters that `source` holds too. */
function sharesRun(text: string, source: string, length: number): boolean {
  for (let start = 0; start + length <= text.length; start += 1) {
    if (source.includes(text.slice(start, start + length))) return true
  }
  return false
}

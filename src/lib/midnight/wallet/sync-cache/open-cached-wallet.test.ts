import type { FacadeState } from '@midnightntwrk/wallet-sdk-facade'
import { MidnightNetwork } from '@sig-net/midnight'
import { afterEach, beforeAll, describe, expect, test } from 'vitest'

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
import type { WalletSyncChain } from '@/lib/midnight/wallet/sync-cache/wallet-sync-chain'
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

let fixture: WalletSyncFixture
let key: WalletSyncKey
const opened: OpenedCachedWallet[] = []

beforeAll(async () => {
  fixture = await buildWalletSyncFixture()
  key = { networkId: NETWORK, unshieldedAddress: fixture.identity.addresses.unshielded }
})

afterEach(async () => {
  await Promise.all(opened.splice(0).map((wallet) => wallet.stop()))
})

function harness(
  options: {
    readonly memory?: MemoryWalletSyncStore
    readonly facade?: FacadeScript
    readonly faults?: { readonly read?: Error; readonly remove?: Error }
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
    stop: () => {
      events.push('facade stopped')
      return Promise.resolve()
    },
  })
  const store: WalletSyncStore = {
    read: (at) =>
      options.faults?.read === undefined ? memory.read(at) : Promise.reject(options.faults.read),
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
      fields: { networkId: NETWORK, err: unreadable },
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
      fields: { networkId: NETWORK, err: stuck },
    },
  ])
})

test('reports sync progress while the facade syncs', async () => {
  const subject = harness({ facade: { states: [SYNCING_STATE] } })
  const reported: WalletSyncProgress[] = []
  await subject.open({ onProgress: (progress) => reported.push(progress) })
  subject.emit(SYNCING_STATE)

  expect(reported).toEqual([SYNCING_PROGRESS])
})

test('a start that fails stops the facade and rejects', async () => {
  const failure = new Error('indexer down')
  const subject = harness({ facade: { start: () => Promise.reject(failure) } })

  await expect(subject.open()).rejects.toBe(failure)
  expect(subject.events.filter((event) => event === 'facade stopped')).toHaveLength(1)
  expect(subject.events.at(-1)).toBe('facade stopped')
})

describe('an abort', () => {
  test.each<{
    name: string
    /** Whether the signal aborts before the open is called. */
    early: boolean
    started: boolean
  }>([
    {
      name: 'an abort during the sync stops the facade and rejects',
      early: false,
      started: true,
    },
    {
      name: 'an abort before the open stops the facade and rejects',
      early: true,
      started: false,
    },
  ])('$name', async ({ early, started }) => {
    const subject = harness({ facade: { waitForSyncedState: () => new Promise(() => undefined) } })
    const reason = new Error('the wallet was disconnected')
    const controller = new AbortController()
    if (early) controller.abort(reason)
    const opening = subject.open({ signal: controller.signal })
    const rejected = expect(opening).rejects.toBe(reason)
    await settle()
    controller.abort(reason)
    await rejected

    expect(subject.events.includes('facade started')).toBe(started)
    expect(subject.events.filter((event) => event === 'facade stopped')).toHaveLength(1)
    expect(subject.events.at(-1)).toBe('facade stopped')
  })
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

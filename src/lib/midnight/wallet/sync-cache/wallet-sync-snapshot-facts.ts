import { z } from 'zod'

import { schemaIssuesText } from '@/lib/midnight/wallet/sync-cache/schema-issues'
import type {
  WalletSyncRefusal,
  WalletSyncSnapshots,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-envelope'

/** What the sub-wallet snapshots record about themselves, read for the saved state's cross-checks. */
export interface SnapshotFacts {
  readonly coinPublicKey: string
  readonly encryptionPublicKey: string
  readonly unshieldedAddress: string
  /** Every UTXO the unshielded snapshot holds, available or booked. */
  readonly utxos: readonly { readonly owner: string; readonly key: string }[]
  /** The unshielded side of every finalized transaction history entry. */
  readonly finalizedUnshielded: readonly {
    readonly succeeded: boolean
    readonly failed: boolean
    readonly id: number
    readonly created: readonly { readonly owner: string; readonly key: string }[]
    readonly spent: readonly string[]
  }[]
  readonly dustPublicKey: string
  readonly networkIds: {
    readonly shielded: string
    readonly unshielded: string
    readonly dust: string
  }
  /** The shielded wallet's cursor, an indexer ledger event id. */
  readonly shieldedEventCursor: bigint
  readonly dustCursor: DustCursor
  /** The unshielded wallet's cursor, an indexer transaction id. */
  readonly unshieldedTransactionCursor: bigint
}

/** The DUST wallet's position, by the sync that moved it. */
export type DustCursor =
  | { readonly syncKind: 'events'; readonly eventId: bigint }
  | { readonly syncKind: 'projections'; readonly blockHeight: bigint }

/**
 * Reads the facts each sub-wallet snapshot and the transaction history record about themselves.
 *
 * @returns The facts, or an `unparseable` refusal naming the first snapshot that lacks them.
 */
export function snapshotFacts(snapshots: WalletSyncSnapshots): SnapshotFacts | WalletSyncRefusal {
  const shielded = readSnapshot('shielded', snapshots.shielded, shieldedFactsSchema)
  if (!shielded.read) return shielded.refusal
  const unshielded = readSnapshot('unshielded', snapshots.unshielded, unshieldedFactsSchema)
  if (!unshielded.read) return unshielded.refusal
  const dust = readSnapshot('dust', snapshots.dust, dustFactsSchema)
  if (!dust.read) return dust.refusal
  const history = readSnapshot(
    'transaction history',
    snapshots.transactionHistory,
    historyFactsSchema,
  )
  if (!history.read) return history.refusal
  const { state } = unshielded.facts
  return {
    coinPublicKey: shielded.facts.publicKeys.coinPublicKey,
    encryptionPublicKey: shielded.facts.publicKeys.encryptionPublicKey,
    unshieldedAddress: unshielded.facts.publicKey.address,
    utxos: [
      ...state.availableUtxos.map((entry) => entry.utxo),
      ...state.pendingUtxos.map((entry) => entry.utxo),
    ].map((utxo) => ({ owner: utxo.owner, key: utxoKey(utxo.intentHash, utxo.outputNo) })),
    finalizedUnshielded: history.facts.entries.flatMap((entry) =>
      entry.lifecycle.status === 'finalized' && entry.unshielded !== undefined
        ? [
            {
              succeeded: entry.status === 'SUCCESS',
              failed: entry.status === 'FAILURE',
              id: entry.unshielded.id,
              created: entry.unshielded.createdUtxos.map((utxo) => ({
                owner: utxo.owner,
                key: utxoKey(utxo.intentHash, utxo.outputIndex),
              })),
              spent: entry.unshielded.spentUtxos.map((utxo) =>
                utxoKey(utxo.intentHash, utxo.outputIndex),
              ),
            },
          ]
        : [],
    ),
    dustPublicKey: dust.facts.publicKey.publicKey,
    networkIds: {
      shielded: shielded.facts.networkId,
      unshielded: unshielded.facts.networkId,
      dust: dust.facts.networkId,
    },
    shieldedEventCursor: shielded.facts.offset,
    dustCursor:
      dust.facts.syncKind === 'events'
        ? { syncKind: 'events', eventId: dust.facts.offset }
        : { syncKind: 'projections', blockHeight: dust.facts.offset },
    unshieldedTransactionCursor: unshielded.facts.appliedId,
  }
}

/**
 * Where the unshielded snapshot and the transaction history disagree: the unshielded cursor is
 * behind a transaction the history finalized, a UTXO the history shows created for this address
 * and never spent is missing from the snapshot, or the snapshot holds a UTXO no finalized
 * transaction created. The unshielded wallet syncs its address's whole history, so the two
 * describe the same transactions.
 *
 * @returns One description per disagreement, empty when they agree.
 */
export function unshieldedInconsistencies(
  facts: SnapshotFacts,
  unshieldedAddress: string,
): string[] {
  const settled = facts.finalizedUnshielded.filter((entry) => !entry.failed)
  const newest = settled.reduce((max, entry) => Math.max(max, entry.id), 0)
  const spent = new Set(settled.flatMap((entry) => entry.spent))
  const created = new Set(
    settled
      .flatMap((entry) => entry.created)
      .filter((utxo) => utxo.owner === unshieldedAddress)
      .map((utxo) => utxo.key),
  )
  const held = new Set(facts.utxos.map((utxo) => utxo.key))
  const lost = settled
    .filter((entry) => entry.succeeded)
    .flatMap((entry) => entry.created)
    .filter(
      (utxo) => utxo.owner === unshieldedAddress && !spent.has(utxo.key) && !held.has(utxo.key),
    )
  const unexplained = [...held].filter((key) => !created.has(key))
  return [
    facts.unshieldedTransactionCursor < BigInt(newest)
      ? [
          `cursor ${String(facts.unshieldedTransactionCursor)} behind finalized transaction ${String(newest)}`,
        ]
      : [],
    lost.length > 0 ? [`${String(lost.length)} unspent UTXO(s) of the history missing`] : [],
    unexplained.length > 0
      ? [`${String(unexplained.length)} UTXO(s) no finalized transaction created`]
      : [],
  ].flat()
}

function utxoKey(intentHash: string, output: number): string {
  return `${intentHash}#${String(output)}`
}

type SnapshotRead<T> =
  | { readonly read: true; readonly facts: T }
  | { readonly read: false; readonly refusal: WalletSyncRefusal }

function readSnapshot<T>(part: string, text: string, schema: z.ZodType<T>): SnapshotRead<T> {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return { read: false, refusal: unreadableFacts(part, 'the text is not JSON') }
  }
  const parsed = schema.safeParse(json)
  return parsed.success
    ? { read: true, facts: parsed.data }
    : {
        read: false,
        refusal: unreadableFacts(part, schemaIssuesText(parsed.error, 'the snapshot')),
      }
}

function unreadableFacts(part: string, cause: string): WalletSyncRefusal {
  return {
    rejection: 'unparseable',
    detail: `the ${part} snapshot does not record its own identity, network and cursor: ${cause}`,
  }
}

const nonEmptyString = z.string().min(1)

/** A decimal integer as the SDK writes its cursors, read as a `bigint`. */
const decimalBigInt = z
  .string()
  .regex(/^-?\d+$/)
  .transform((text) => BigInt(text))

const utxoSchema = z.object({
  owner: z.string(),
  intentHash: z.string(),
  outputNo: z.number(),
})

const snapshotFormatFields = {
  version: nonEmptyString,
  writtenBy: nonEmptyString,
}

const shieldedFactsSchema = z.object({
  ...snapshotFormatFields,
  publicKeys: z.object({ coinPublicKey: z.string(), encryptionPublicKey: z.string() }),
  networkId: z.string(),
  offset: decimalBigInt,
})

const unshieldedFactsSchema = z.object({
  ...snapshotFormatFields,
  publicKey: z.object({ address: z.string() }),
  networkId: z.string(),
  appliedId: decimalBigInt,
  state: z.object({
    availableUtxos: z.array(z.object({ utxo: utxoSchema })),
    pendingUtxos: z.array(z.object({ utxo: utxoSchema })),
  }),
})

const historyFactsSchema = z.object({
  version: nonEmptyString,
  entries: z.array(
    z.object({
      status: z.string().optional(),
      lifecycle: z.object({ status: z.string() }),
      unshielded: z
        .object({
          id: z.number(),
          createdUtxos: z.array(
            z.object({ owner: z.string(), intentHash: z.string(), outputIndex: z.number() }),
          ),
          spentUtxos: z.array(z.object({ intentHash: z.string(), outputIndex: z.number() })),
        })
        .optional(),
    }),
  ),
})

const dustFactsSchema = z.object({
  ...snapshotFormatFields,
  publicKey: z.object({ publicKey: z.string() }),
  networkId: z.string(),
  syncKind: z.enum(['events', 'projections']),
  offset: decimalBigInt,
})

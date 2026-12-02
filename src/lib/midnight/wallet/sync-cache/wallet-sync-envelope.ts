import { z } from 'zod'

import type { MidnightNetworkId } from '@/lib/config/midnight-network-config'

/** The envelope format this build writes and the only one it reads. */
export const WALLET_SYNC_FORMAT_VERSION = 1

const nonEmptyString = z.string().min(1)

const chainBlockSchema = z.strictObject({
  height: z.number().int().nonnegative(),
  hash: nonEmptyString,
})

/** A wallet's saved sync state as it is stored: an unknown property fails the parse. */
export const walletSyncEnvelopeSchema = z.strictObject({
  formatVersion: z.literal(WALLET_SYNC_FORMAT_VERSION),
  networkId: nonEmptyString,
  addresses: z.strictObject({
    unshielded: nonEmptyString,
    shielded: nonEmptyString,
    dust: nonEmptyString,
  }),
  chainAnchor: z.strictObject({ genesisHash: nonEmptyString, seenBlock: chainBlockSchema }),
  skipLedgerV8DustHistory: z.boolean(),
  savedAt: nonEmptyString,
  snapshots: z.strictObject({
    shielded: nonEmptyString,
    unshielded: nonEmptyString,
    dust: nonEmptyString,
    transactionHistory: nonEmptyString,
    transactionLifecycle: nonEmptyString,
  }),
  checksum: z.string().regex(/^[0-9a-f]{64}$/),
})

/** A saved sync state: it holds no seed and no secret key, and it reveals the wallet's balances. */
export type WalletSyncEnvelope = z.infer<typeof walletSyncEnvelopeSchema>

/** An envelope before it is sealed with its checksum. */
export type WalletSyncFields = Omit<WalletSyncEnvelope, 'checksum'>

/** The wallet SDK's serialised state, one text per sub-wallet and per transaction store. */
export type WalletSyncSnapshots = WalletSyncEnvelope['snapshots']

/** The chain a state was saved on: its genesis block and one block the wallet's chain had reached. */
export type WalletSyncChainAnchor = WalletSyncEnvelope['chainAnchor']

/** A block the indexer reports, by height and hash. */
export type ChainBlock = WalletSyncChainAnchor['seenBlock']

/**
 * The SHA-256 checksum that seals an envelope, taken over every field in a fixed order.
 *
 * @param fields - The envelope without its checksum.
 * @returns The checksum, as lowercase hex.
 */
export async function walletSyncChecksum(fields: WalletSyncFields): Promise<string> {
  const { addresses, chainAnchor, snapshots } = fields
  const canonical = JSON.stringify([
    fields.formatVersion,
    fields.networkId,
    [addresses.unshielded, addresses.shielded, addresses.dust],
    [chainAnchor.genesisHash, chainAnchor.seenBlock.height, chainAnchor.seenBlock.hash],
    fields.skipLedgerV8DustHistory,
    fields.savedAt,
    [
      snapshots.shielded,
      snapshots.unshielded,
      snapshots.dust,
      snapshots.transactionHistory,
      snapshots.transactionLifecycle,
    ],
  ])
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical))
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * Seals an envelope with its {@link walletSyncChecksum}, replacing any checksum it carries.
 *
 * @param fields - The envelope's fields.
 * @returns The sealed envelope, ready to store.
 */
export async function sealWalletSyncEnvelope(
  fields: WalletSyncFields,
): Promise<WalletSyncEnvelope> {
  return { ...fields, checksum: await walletSyncChecksum(fields) }
}

/** Why a saved sync state is refused. */
export const WALLET_SYNC_REJECTIONS = [
  'unparseable',
  'unsupported-format',
  'checksum-mismatch',
  'network-mismatch',
  'dust-history-setting-mismatch',
  'identity-mismatch',
  'inconsistent-snapshots',
  'chain-mismatch',
  'snapshot-unreadable',
] as const

/** One kind of refusal. */
export type WalletSyncRejection = (typeof WALLET_SYNC_REJECTIONS)[number]

/** A refused sync state: the rejection and what exactly disagreed. */
export interface WalletSyncRefusal {
  readonly rejection: WalletSyncRejection
  /** What disagreed, for the log line or error message. */
  readonly detail: string
}

/** The facts about the wallet being opened that a saved sync state must agree with. */
export interface WalletSyncIdentity {
  /** The network the wallet syncs on. */
  readonly networkId: MidnightNetworkId
  /** The wallet's addresses, derived from its seed. */
  readonly addresses: WalletSyncEnvelope['addresses']
  /** The shielded coin public key, as hex. */
  readonly coinPublicKey: string
  /** The shielded encryption public key, as hex. */
  readonly encryptionPublicKey: string
  readonly dustPublicKey: bigint
  /** Whether the DUST wallet skips the ledger 8 DUST history, which a restore cannot change. */
  readonly skipLedgerV8DustHistory: boolean
}

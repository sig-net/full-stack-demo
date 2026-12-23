import { MidnightNetwork } from '@sig-net/midnight'

import { quotedValue } from '@/lib/midnight/wallet/sync-cache/quoted-value'
import type { WalletSyncChain } from '@/lib/midnight/wallet/sync-cache/wallet-sync-chain'
import type {
  WalletSyncEnvelope,
  WalletSyncRefusal,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-envelope'
import { snapshotFacts } from '@/lib/midnight/wallet/sync-cache/wallet-sync-snapshot-facts'

/**
 * Checks that a saved sync state belongs to the chain the wallet syncs on now: the chain holds
 * the anchor's genesis, the seen block is past genesis and at its height on the chain, and no
 * cursor is past the tip. A tip below the seen block refuses the state on `undeployed`, whose
 * chain restarts under the same genesis, and throws on a deployed network, where only an indexer
 * still catching up explains it.
 *
 * @param envelope - A state the envelope check accepted.
 * @param chain - Reads the wallet's chain.
 * @returns The refusal, or undefined when the state is on this chain.
 * @throws {Error} If the chain cannot be reached or a deployed network's indexer is behind the
 *   seen block, neither of which says anything about the state.
 */
export async function checkWalletSyncChain(
  envelope: WalletSyncEnvelope,
  chain: WalletSyncChain,
): Promise<WalletSyncRefusal | undefined> {
  const { genesisHash, seenBlock } = envelope.chainAnchor
  const [genesis, seen, tip] = await Promise.all([
    chain.readBlock(0),
    chain.readBlock(seenBlock.height),
    chain.readTip(),
  ])
  const beyond = (detail: string): WalletSyncRefusal => ({ rejection: 'chain-mismatch', detail })
  if (genesis?.hash !== genesisHash) {
    return beyond(`the chain's genesis is not ${quotedValue(genesisHash)}`)
  }
  if (seenBlock.height === 0) {
    return beyond('the seen block is the genesis block, which a restarted chain repeats')
  }
  if (seenBlock.height > tip.block.height) {
    const behind = `seen block ${String(seenBlock.height)} is past the tip at ${String(tip.block.height)}`
    if (envelope.networkId === LOCAL_NETWORK_ID) return beyond(behind)
    throw new Error(
      `the saved sync state's ${behind} on ${quotedValue(envelope.networkId)}: the indexer is still catching up, retry once it has`,
    )
  }
  if (seen?.hash !== seenBlock.hash) {
    return beyond(
      `the chain holds no block ${String(seenBlock.height)} ${quotedValue(seenBlock.hash)} under genesis ${quotedValue(genesisHash)}`,
    )
  }
  const facts = snapshotFacts(envelope.snapshots)
  if ('rejection' in facts) return facts
  const eventBound =
    tip.lastLedgerEventId === undefined
      ? undefined
      : tip.lastLedgerEventId + LEDGER_EVENT_CURSOR_SLACK
  const pastTip = [
    eventBound !== undefined && facts.shieldedEventCursor > eventBound
      ? [`shielded cursor ${String(facts.shieldedEventCursor)}`]
      : [],
    facts.dustCursor.syncKind === 'events' &&
    eventBound !== undefined &&
    facts.dustCursor.eventId > eventBound
      ? [`dust cursor ${String(facts.dustCursor.eventId)}`]
      : [],
    facts.dustCursor.syncKind === 'projections' &&
    facts.dustCursor.blockHeight > BigInt(tip.block.height)
      ? [`dust block ${String(facts.dustCursor.blockHeight)}`]
      : [],
    tip.lastTransactionId !== undefined && facts.unshieldedTransactionCursor > tip.lastTransactionId
      ? [`unshielded cursor ${String(facts.unshieldedTransactionCursor)}`]
      : [],
  ].flat()
  if (pastTip.length > 0) {
    return beyond(
      `${pastTip.join(', ')} past the chain's tip at ${String(tip.block.height)}, newest ledger event ${String(tip.lastLedgerEventId)} or transaction ${String(tip.lastTransactionId)}`,
    )
  }
  return undefined
}

/** How far a ledger event cursor may run past the newest event id, as a cursor can name the next event to read. */
const LEDGER_EVENT_CURSOR_SLACK = 1n

/** The local chain, which restarts under the same genesis, as the envelope's plain network string. */
const LOCAL_NETWORK_ID: string = MidnightNetwork.Undeployed

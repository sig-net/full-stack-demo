import type { ChainBlock } from '@/lib/midnight/wallet/sync-cache/wallet-sync-envelope'

/** The chain reads a saved sync state is validated and anchored with. */
export interface WalletSyncChain {
  /**
   * Reads one block from the chain the wallet syncs on.
   *
   * @param height - The block height, or undefined for the latest block.
   * @param signal - Ends the read when it aborts.
   * @returns The block, or undefined when the chain has no block at that height.
   * @throws {Error} If the chain cannot be reached or answers in an unexpected shape.
   * @throws `signal`'s reason, once it aborts.
   */
  readBlock(height?: number, signal?: AbortSignal): Promise<ChainBlock | undefined>
  /**
   * @param signal - Ends the read when it aborts.
   * @throws {Error} If the chain cannot be reached.
   * @throws `signal`'s reason, once it aborts.
   */
  readTip(signal?: AbortSignal): Promise<ChainTip>
}

/** The chain's tip as a saved state's cursors are bounded by it. */
export interface ChainTip {
  /** The latest block. */
  readonly block: ChainBlock
  /** The newest transaction id near the tip, which bounds the unshielded wallet's cursor, or undefined when none was found. */
  readonly lastTransactionId: bigint | undefined
  /** The newest ledger event id near the tip, which bounds the shielded and DUST cursors, or undefined when none was found. */
  readonly lastLedgerEventId: bigint | undefined
}

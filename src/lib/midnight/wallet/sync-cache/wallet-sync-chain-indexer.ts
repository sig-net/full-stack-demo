import { redactUrlQuery } from '@sig-net/midnight'
import { z } from 'zod'

import { schemaIssuesText } from '@/lib/midnight/wallet/sync-cache/schema-issues'
import type { ChainTip, WalletSyncChain } from '@/lib/midnight/wallet/sync-cache/wallet-sync-chain'
import type {
  ChainBlock,
  WalletSyncChainAnchor,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-envelope'

/**
 * A {@link WalletSyncChain} over an indexer's GraphQL `block` query, whose tip ids come from the
 * newest block within 64 blocks of the tip that holds a transaction, and stay undefined on a
 * chain quieter than that.
 *
 * @param indexerURL - The indexer's HTTP GraphQL endpoint.
 * @param request - Sends the query, `fetch` unless a test answers it.
 * @returns The chain reads.
 */
export function indexerWalletSyncChain(
  indexerURL: string,
  request: typeof fetch = (input, init) => fetch(input, init),
): WalletSyncChain {
  const query = <T>(
    text: string,
    height: number | undefined,
    blockSchema: z.ZodType<T>,
    signal: AbortSignal | undefined,
  ): Promise<T | undefined> =>
    indexerBlockQuery(indexerURL, request, text, height, blockSchema, signal)
  const readTipBlock = (
    height: number | undefined,
    signal: AbortSignal | undefined,
  ): Promise<TipBlock | undefined> =>
    query(
      'query WalletCacheTip($offset: BlockOffset) { block(offset: $offset) { height hash transactions { id zswapLedgerEvents { maxId } dustLedgerEvents { maxId } } } }',
      height,
      tipBlockSchema,
      signal,
    )
  return {
    readBlock: (height, signal) =>
      query(
        'query WalletCacheBlock($offset: BlockOffset) { block(offset: $offset) { height hash } }',
        height,
        chainBlockSchema,
        signal,
      ),
    async readTip(signal): Promise<ChainTip> {
      const tip = await readTipBlock(undefined, signal)
      if (tip === undefined) {
        throw new Error(`indexer ${redactUrlQuery(indexerURL)} reports no latest block`)
      }
      let lastTransactionId: bigint | undefined
      let lastLedgerEventId: bigint | undefined
      for (
        let depth = 0;
        depth < TIP_TRANSACTION_SEARCH_DEPTH && tip.height - depth >= 0;
        depth++
      ) {
        const block = depth === 0 ? tip : await readTipBlock(tip.height - depth, signal)
        const transactions = block?.transactions ?? []
        if (transactions.length === 0) continue
        lastTransactionId = BigInt(Math.max(...transactions.map((transaction) => transaction.id)))
        const eventIds = transactions.flatMap((transaction) =>
          [...transaction.zswapLedgerEvents, ...transaction.dustLedgerEvents].map(
            (event) => event.maxId,
          ),
        )
        lastLedgerEventId = eventIds.length === 0 ? undefined : BigInt(Math.max(...eventIds))
        break
      }
      return { block: { height: tip.height, hash: tip.hash }, lastTransactionId, lastLedgerEventId }
    },
  }
}

/**
 * The anchor a state saved now records: the genesis block's hash and the latest block, since a
 * restarted local chain repeats its genesis block and only a later block tells one run of it from
 * the next.
 *
 * @param chain - Reads the wallet's chain.
 * @param signal - Ends both reads when it aborts.
 * @returns The anchor, or undefined while the latest block is the genesis block.
 * @throws {Error} If the chain cannot be reached or reports no genesis or latest block.
 * @throws `signal`'s reason, once it aborts.
 */
export async function readChainAnchor(
  chain: WalletSyncChain,
  signal?: AbortSignal,
): Promise<WalletSyncChainAnchor | undefined> {
  const [genesis, latest] = await Promise.all([
    chain.readBlock(0, signal),
    chain.readBlock(undefined, signal),
  ])
  if (genesis === undefined || latest === undefined) {
    throw new Error('the indexer reports no genesis or latest block to anchor a sync state to')
  }
  if (latest.height === 0) return undefined
  return { genesisHash: genesis.hash, seenBlock: latest }
}

const TIP_TRANSACTION_SEARCH_DEPTH = 64

const chainBlockSchema: z.ZodType<ChainBlock> = z.object({
  height: z.number().int().nonnegative(),
  hash: z.string().min(1),
})

const tipBlockSchema = z.object({
  height: z.number().int().nonnegative(),
  hash: z.string().min(1),
  transactions: z.array(
    z.object({
      id: z.number(),
      zswapLedgerEvents: z.array(z.object({ maxId: z.number() })),
      dustLedgerEvents: z.array(z.object({ maxId: z.number() })),
    }),
  ),
})

type TipBlock = z.infer<typeof tipBlockSchema>

const graphqlErrorsSchema = z.array(z.object({ message: z.string() })).optional()

async function indexerBlockQuery<T>(
  indexerURL: string,
  request: typeof fetch,
  query: string,
  height: number | undefined,
  blockSchema: z.ZodType<T>,
  signal: AbortSignal | undefined,
): Promise<T | undefined> {
  const indexer = redactUrlQuery(indexerURL)
  signal?.throwIfAborted()
  const response = await request(indexerURL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables: height === undefined ? {} : { offset: { height } } }),
    signal,
  }).catch((error: unknown) => {
    signal?.throwIfAborted()
    // The request's own error can quote the URL it was sent to, query and all.
    const message = error instanceof Error ? error.message : String(error)
    const queryStart = indexerURL.indexOf('?')
    const redacted =
      queryStart === -1
        ? message
        : message.replaceAll(indexerURL.slice(queryStart), indexer.slice(indexer.indexOf('?')))
    throw new Error(`indexer ${indexer} cannot be reached for the block query`, {
      cause: new Error(redacted),
    })
  })
  const text = await response.text().catch((error: unknown) => {
    signal?.throwIfAborted()
    throw error
  })
  if (!response.ok) {
    throw new Error(
      `indexer ${indexer} answered the block query with HTTP ${String(response.status)}`,
    )
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error(`indexer ${indexer} answered the block query with text that is not JSON`)
  }
  const answer = z
    .object({
      data: z.object({ block: blockSchema.nullable() }).nullable().optional(),
      errors: graphqlErrorsSchema,
    })
    .safeParse(json)
  if (!answer.success) {
    throw new Error(
      `indexer ${indexer} answered the block query in an unexpected shape: ${schemaIssuesText(answer.error, 'the answer')}`,
    )
  }
  const errors = answer.data.errors ?? []
  if (errors.length > 0) {
    throw new Error(
      `indexer ${indexer} refused the block query: ${errors.map((error) => error.message).join(', ')}`,
    )
  }
  return answer.data.data?.block ?? undefined
}

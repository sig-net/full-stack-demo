import { describe, expect, test } from 'vitest'
import { z } from 'zod'

import {
  indexerWalletSyncChain,
  readChainAnchor,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-chain-indexer'

const INDEXER_URL = 'http://indexer.test/api/v4/graphql'

const graphqlRequestSchema = z.object({
  query: z.string(),
  variables: z.object({ offset: z.object({ height: z.number() }).optional() }),
})

/** A transaction as the tip query selects it. */
interface IndexerTransaction {
  readonly id: number
  readonly zswapLedgerEvents: readonly { readonly maxId: number }[]
  readonly dustLedgerEvents: readonly { readonly maxId: number }[]
}

/** A chain the fake indexer answers from: each block's hash and transactions, by height. */
type IndexerBlocks = ReadonlyMap<
  number,
  { readonly hash: string; readonly transactions: readonly IndexerTransaction[] }
>

/** An indexer that answers both block queries from `blocks`, the highest being the latest. */
function indexerOf(blocks: IndexerBlocks): typeof fetch {
  return (_input, init) => {
    const { query, variables } = graphqlRequestSchema.parse(
      JSON.parse(z.string().parse(init?.body)),
    )
    const height = variables.offset?.height ?? Math.max(...blocks.keys())
    const block = blocks.get(height)
    const selected =
      block === undefined
        ? null
        : query.includes('transactions')
          ? { height, hash: block.hash, transactions: block.transactions }
          : { height, hash: block.hash }
    return Promise.resolve(Response.json({ data: { block: selected } }))
  }
}

const QUIET = { transactions: [] }

describe('indexerWalletSyncChain', () => {
  test('reads a block by height and the latest block', async () => {
    const chain = indexerWalletSyncChain(
      INDEXER_URL,
      indexerOf(
        new Map([
          [0, { hash: 'aa', ...QUIET }],
          [1, { hash: 'b1', ...QUIET }],
          [2, { hash: 'b2', ...QUIET }],
        ]),
      ),
    )
    await expect(chain.readBlock(1)).resolves.toEqual({ height: 1, hash: 'b1' })
    await expect(chain.readBlock()).resolves.toEqual({ height: 2, hash: 'b2' })
    await expect(chain.readBlock(3)).resolves.toBeUndefined()
  })

  test('hands the signal to the request', async () => {
    const answer = indexerOf(
      new Map([
        [0, { hash: 'aa', ...QUIET }],
        [1, { hash: 'b1', ...QUIET }],
      ]),
    )
    const handed: (AbortSignal | null | undefined)[] = []
    const chain = indexerWalletSyncChain(INDEXER_URL, (input, init) => {
      handed.push(init?.signal)
      return answer(input, init)
    })
    const { signal } = new AbortController()
    await chain.readBlock(1, signal)
    await chain.readTip(signal)
    await readChainAnchor(chain, signal)

    // One block read, a tip read that searches both blocks, and the anchor's two reads.
    expect(handed).toEqual([signal, signal, signal, signal, signal])
  })

  test("an aborted request rejects with the signal's reason", async () => {
    const reason = new Error('the wallet was disconnected')
    const controller = new AbortController()
    const chain = indexerWalletSyncChain(
      INDEXER_URL,
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('This operation was aborted', 'AbortError'))
          })
        }),
    )
    const block = expect(chain.readBlock(1, controller.signal)).rejects.toBe(reason)
    const tip = expect(chain.readTip(controller.signal)).rejects.toBe(reason)
    controller.abort(reason)
    await block
    await tip
    await expect(chain.readBlock(1, controller.signal)).rejects.toBe(reason)
  })

  test('finds the newest transaction and ledger event within 64 blocks of the tip', async () => {
    const chain = indexerWalletSyncChain(
      INDEXER_URL,
      indexerOf(
        new Map([
          [
            140,
            {
              hash: 'old',
              transactions: [{ id: 99, zswapLedgerEvents: [{ maxId: 999 }], dustLedgerEvents: [] }],
            },
          ],
          [
            150,
            {
              hash: 'busy',
              transactions: [
                { id: 10, zswapLedgerEvents: [{ maxId: 30 }], dustLedgerEvents: [] },
                { id: 12, zswapLedgerEvents: [], dustLedgerEvents: [{ maxId: 41 }] },
              ],
            },
          ],
          [200, { hash: 'tip', ...QUIET }],
        ]),
      ),
    )
    await expect(chain.readTip()).resolves.toEqual({
      block: { height: 200, hash: 'tip' },
      lastTransactionId: 12n,
      lastLedgerEventId: 41n,
    })
  })

  test('reports no ids when those blocks hold no transaction', async () => {
    const chain = indexerWalletSyncChain(
      INDEXER_URL,
      indexerOf(
        new Map([
          [
            136,
            {
              hash: 'beyond the search',
              transactions: [{ id: 7, zswapLedgerEvents: [{ maxId: 8 }], dustLedgerEvents: [] }],
            },
          ],
          [200, { hash: 'tip', ...QUIET }],
        ]),
      ),
    )
    await expect(chain.readTip()).resolves.toEqual({
      block: { height: 200, hash: 'tip' },
      lastTransactionId: undefined,
      lastLedgerEventId: undefined,
    })
  })
})

describe('readChainAnchor', () => {
  test('anchors to the genesis and the latest block', async () => {
    const chain = indexerWalletSyncChain(
      INDEXER_URL,
      indexerOf(
        new Map([
          [0, { hash: 'aa', ...QUIET }],
          [150, { hash: 'tip', ...QUIET }],
        ]),
      ),
    )
    await expect(readChainAnchor(chain)).resolves.toEqual({
      genesisHash: 'aa',
      seenBlock: { height: 150, hash: 'tip' },
    })
  })

  test('has no anchor while the latest block is genesis', async () => {
    const chain = indexerWalletSyncChain(
      INDEXER_URL,
      indexerOf(new Map([[0, { hash: 'aa', ...QUIET }]])),
    )
    await expect(readChainAnchor(chain)).resolves.toBeUndefined()
  })
})

describe('an error names the indexer without its query', () => {
  const SECRET_URL = `${INDEXER_URL}?project_id=secret`

  const CASES: readonly { readonly name: string; readonly request: typeof fetch }[] = [
    {
      name: 'answered with HTTP 500',
      request: () =>
        Promise.resolve(
          Response.json({ data: { block: { height: 1, hash: 'b1' } } }, { status: 500 }),
        ),
    },
    {
      name: 'answered with a GraphQL error',
      request: () =>
        Promise.resolve(Response.json({ errors: [{ message: 'unknown field' }], data: null })),
    },
    {
      name: 'a rejected request',
      request: () => Promise.reject(new TypeError(`fetch to ${SECRET_URL} failed`)),
    },
  ]

  test.each(CASES)('$name', async ({ request }) => {
    const failure: unknown = await indexerWalletSyncChain(SECRET_URL, request)
      .readBlock(1)
      .then(
        () => undefined,
        (error: unknown) => error,
      )
    if (!(failure instanceof Error)) throw new Error('the read did not fail')
    const messages: string[] = []
    for (let error: unknown = failure; error instanceof Error; error = error.cause) {
      messages.push(error.message)
    }
    expect(failure.message).toContain(`indexer ${INDEXER_URL}?project_id=REDACTED`)
    expect(messages.filter((message) => message.includes('secret'))).toEqual([])
  })
})

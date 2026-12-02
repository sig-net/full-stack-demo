import { describe, expect, test } from 'vitest'

import { storeFailureOf } from '@/lib/midnight/wallet/sync-cache/store-failure'

/** An error shaped as drizzle's `DrizzleQueryError`, whose message, query and params quote what was stored. */
function queryError(cause?: unknown): Error {
  return Object.assign(new Error('Failed query: insert into state\nparams: mn_addr_secret'), {
    query: 'insert into state',
    params: ['mn_addr_secret'],
    cause,
  })
}

function named(name: string, fields: object = {}): Error {
  const error = new Error(`${name} quotes mn_addr_secret`)
  error.name = name
  return Object.assign(error, fields)
}

function circular(): Error {
  const error = named('LoopError')
  error.cause = error
  return error
}

describe('storeFailureOf', () => {
  test.each<{ name: string; caught: () => unknown; message: string }>([
    {
      name: 'names an error by its kind and never by its message',
      caught: () => named('TimeoutError'),
      message: 'TimeoutError',
    },
    {
      name: 'names each cause down the chain',
      caught: () => queryError(named('ConnectionError', { cause: named('SocketError') })),
      message: 'Error caused by ConnectionError caused by SocketError',
    },
    {
      name: "adds a cause's code in brackets",
      caught: () => queryError(named('PostgresError', { code: '23505' })),
      message: 'Error caused by PostgresError [23505]',
    },
    {
      name: 'a thrown non-Error has a fixed text',
      caught: () => 'mn_addr_secret',
      message: 'a non-Error was thrown',
    },
    {
      name: 'leaves out a code that is not a string',
      caught: () => named('SystemError', { code: 42 }),
      message: 'SystemError',
    },
    {
      name: 'stops at a cause that is not an Error',
      caught: () => named('OuterError', { cause: 'mn_addr_secret' }),
      message: 'OuterError',
    },
    {
      name: 'ends on a cause chain that loops',
      caught: circular,
      message: 'LoopError',
    },
  ])('$name', ({ caught, message }) => {
    const failure = storeFailureOf(caught())
    expect(failure.message).toBe(message)
    expect(failure.cause).toBeUndefined()
    expect(JSON.stringify(Object.entries(failure))).toBe('[]')
  })
})

import { expect, test } from 'vitest'

import { ConsoleLogger } from '@/lib/logging/logger-console'
import type { LogFields, LogLevel } from '@/lib/logging/logger'

type Sink = Pick<Console, LogLevel>

const sinkOf = (): Sink & { calls: { level: LogLevel; args: unknown[] }[] } => {
  const calls: { level: LogLevel; args: unknown[] }[] = []
  const write =
    (level: LogLevel) =>
    (...args: unknown[]): void => {
      calls.push({ level, args })
    }
  return {
    calls,
    debug: write('debug'),
    info: write('info'),
    warn: write('warn'),
    error: write('error'),
  }
}

test.each<{
  name: string
  write: (logger: ConsoleLogger) => void
  bound: LogFields
  expected: { level: LogLevel; args: unknown[] }[]
}>([
  {
    name: 'writes each level to the sink method of its name',
    bound: { component: 'SeedWallet' },
    write: (logger) => {
      logger.debug('a debug fact', { count: 1 })
      logger.info('an info fact', { count: 2 })
      logger.warn('a warn fact')
      logger.error('an error fact', { networkId: 'undeployed' })
    },
    expected: [
      { level: 'debug', args: ['a debug fact', { component: 'SeedWallet', count: 1 }] },
      { level: 'info', args: ['an info fact', { component: 'SeedWallet', count: 2 }] },
      { level: 'warn', args: ['a warn fact', { component: 'SeedWallet' }] },
      {
        level: 'error',
        args: ['an error fact', { component: 'SeedWallet', networkId: 'undeployed' }],
      },
    ],
  },
  {
    name: "a child's lines carry the fields it was bound with",
    bound: {},
    write: (logger) => {
      const child = logger.child({ component: 'SeedWallet' })
      child.child({ networkId: 'preview' }).info('opened', { count: 3 })
      child.warn('not removed', { component: 'Override' })
      logger.info('root line')
    },
    expected: [
      {
        level: 'info',
        args: ['opened', { component: 'SeedWallet', networkId: 'preview', count: 3 }],
      },
      { level: 'warn', args: ['not removed', { component: 'Override' }] },
      { level: 'info', args: ['root line', {}] },
    ],
  },
])('$name', ({ bound, write, expected }) => {
  const sink = sinkOf()
  write(new ConsoleLogger(sink, bound))
  expect(sink.calls).toEqual(expected)
})

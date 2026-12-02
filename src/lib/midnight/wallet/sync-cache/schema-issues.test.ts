import { describe, expect, test } from 'vitest'
import { z } from 'zod'

import { schemaIssuesText } from '@/lib/midnight/wallet/sync-cache/schema-issues'

/** 400 characters in which no run of 4 repeats. */
const LONG_VALUE = Array.from(
  { length: 100 },
  (_, index) => `w${String(index).padStart(2, '0')}-`,
).join('')

describe('schemaIssuesText', () => {
  test.each<{ name: string; schema: z.ZodType; input: unknown; text: string }>([
    {
      name: 'names each failing path and the kind of its failure',
      schema: z.strictObject({
        cursor: z.string().regex(/^\d+$/),
        keys: z.object({ coin: z.string() }),
        entries: z.array(z.number()),
      }),
      input: { cursor: 'abc', keys: {}, entries: [1, 'two'], extra: true },
      text: 'cursor: invalid_format, keys.coin: invalid_type, entries.1: invalid_type, the part: unrecognized_keys',
    },
    {
      name: 'names the root when the path is empty',
      schema: z.object({ cursor: z.string() }),
      input: 'not an object',
      text: 'the part: invalid_type',
    },
    {
      name: 'cuts a path segment to 64 characters',
      schema: z.record(z.string(), z.number()),
      input: { [LONG_VALUE]: 'not a number' },
      text: `${LONG_VALUE.slice(0, 64)} (cut): invalid_type`,
    },
    {
      name: 'quotes no value the schema was given',
      schema: z.object({
        cursor: z.string().regex(/^\d+$/),
        network: z.enum(['preview', 'preprod']),
        version: z.literal('1'),
        owner: z.string().max(64),
        id: z.number(),
      }),
      input: {
        cursor: LONG_VALUE,
        network: LONG_VALUE,
        version: LONG_VALUE,
        owner: LONG_VALUE,
        id: LONG_VALUE,
      },
      text: 'cursor: invalid_format, network: invalid_value, version: invalid_value, owner: too_big, id: invalid_type',
    },
  ])('$name', ({ schema, input, text }) => {
    const parsed = schema.safeParse(input)
    if (parsed.success) throw new Error('the input parsed')
    expect(schemaIssuesText(parsed.error, 'the part')).toBe(text)
  })
})

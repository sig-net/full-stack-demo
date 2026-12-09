import { describe, expect, test } from 'vitest'

import { quotedValue } from '@/lib/midnight/wallet/sync-cache/quoted-value'

describe('quotedValue', () => {
  test.each<{ name: string; value: string; quoted: string }>([
    {
      name: 'leaves a value of 64 characters as it is',
      value: 'a'.repeat(64),
      quoted: 'a'.repeat(64),
    },
    {
      name: 'cuts a longer value to 64 characters and says so',
      value: `${'a'.repeat(64)}b`,
      quoted: `${'a'.repeat(64)} (cut)`,
    },
  ])('$name', ({ value, quoted }) => {
    expect(quotedValue(value)).toBe(quoted)
  })
})

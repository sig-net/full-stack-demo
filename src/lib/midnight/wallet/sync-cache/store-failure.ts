/**
 * Names what a failed store call threw by its kind: the `name` of the error and of each error down
 * its `cause` chain, with an error's string `code` in brackets. A store's error message can quote
 * the saved state or the wallet's address, so the answer carries none of it.
 *
 * @param caught - What the store call threw.
 * @returns An error fit for a log line's `err` field.
 */
export function storeFailureOf(caught: unknown): Error {
  if (!(caught instanceof Error)) return new Error('a non-Error was thrown')
  const kinds: string[] = []
  const seen = new Set<unknown>()
  let current: unknown = caught
  while (current instanceof Error && !seen.has(current)) {
    seen.add(current)
    const code = 'code' in current && typeof current.code === 'string' ? ` [${current.code}]` : ''
    kinds.push(`${current.name}${code}`)
    current = current.cause
  }
  return new Error(kinds.join(' caused by '))
}

/** A value read from a saved state, cut to the length a refusal's detail or an error may quote. */
export function quotedValue(value: string): string {
  return value.length > QUOTED_VALUE_LENGTH ? `${value.slice(0, QUOTED_VALUE_LENGTH)} (cut)` : value
}

/** How many characters of a value read from a saved state a refusal's detail or an error quotes. */
const QUOTED_VALUE_LENGTH = 64

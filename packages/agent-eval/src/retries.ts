import * as z from 'zod/mini'

/**
 * The number of additional times to run each trial combination. Reports use
 * the median of all runs for each combination.
 */
const RetriesSchema = z.int().check(z.minimum(0))

const RetriesConfigSchema = z._default(RetriesSchema, 0)

function parseRetries(input: string): number {
  const value = Number(input)
  if (!/^\d+$/.test(input.trim()) || !RetriesSchema.safeParse(value).success) {
    throw new Error(`Expected --retries to be a non-negative integer, received: ${JSON.stringify(input)}`)
  }
  return value
}

/**
 * Creates `retries + 1` runs for each trial combination using `create`.
 */
function repeatTrials<T>(retries: number, create: () => T): Array<T> {
  return Array.from({length: retries + 1}, create)
}

export {RetriesConfigSchema, parseRetries, repeatTrials}

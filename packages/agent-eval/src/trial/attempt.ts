import * as z from 'zod/mini'

const AttemptCountSchema = z.int().check(z.positive())

const TrialAttemptSchema = z
  .object({
    groupId: z.string(),
    index: AttemptCountSchema,
    total: z.int().check(z.gte(2)),
  })
  .check(
    z.refine(attempt => attempt.index <= attempt.total, {
      message: 'Attempt index must not exceed the total',
      path: ['index'],
    }),
  )

export {AttemptCountSchema, TrialAttemptSchema}

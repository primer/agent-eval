import * as z from 'zod/mini'

const models = [
  {
    name: 'claude-fable-5',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    name: 'claude-fable-5.1',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    name: 'claude-fable-5.2',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    name: 'claude-haiku-5.5',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    name: 'claude-opus-4.6',
    reasoningEfforts: ['low', 'medium', 'high', 'max'],
  },
  {
    name: 'claude-opus-4.7',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    name: 'claude-opus-4.8',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    name: 'claude-opus-5',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    name: 'claude-opus-5.5',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    name: 'claude-opus-5.6',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    name: 'claude-sonnet-4.6',
    reasoningEfforts: ['low', 'medium', 'high', 'max'],
  },
  {
    name: 'claude-sonnet-5',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    name: 'claude-sonnet-5.5',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    name: 'claude-sonnet-5.6',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    name: 'fusion',
    reasoningEfforts: ['standard', 'high', 'max'],
  },
  {
    name: 'gemini-3.1-pro-preview',
    reasoningEfforts: ['low', 'medium', 'high'],
  },
  {
    name: 'gemini-3.5-flash',
    reasoningEfforts: ['minimal', 'low', 'medium', 'high'],
  },
  {
    name: 'gemini-4-neon',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
  },
  {
    name: 'gpt-5.4',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
  },
  {
    name: 'gpt-5.4-mini',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
  },
  {
    name: 'gpt-5.5',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
  },
  {
    name: 'gpt-5.6-luna',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    name: 'gpt-5.6-sol',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    name: 'gpt-5.6-terra',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    name: 'gpt-6-astra',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    name: 'gpt-6-luna',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    name: 'gpt-6-sol',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    name: 'gpt-6.1-sol',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    name: 'gpt-6.2-astra',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    name: 'gpt-6.2-sol',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    name: 'gpt-6.3-astra',
    reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
] as const

const reasoningEffortsByModel = new Map<string, ReadonlySet<string>>(
  models.map(model => {
    return [model.name, new Set<string>(model.reasoningEfforts)]
  }),
)

type ModelConfig = (typeof models)[number]
type Model = ModelConfig['name']
type ReasoningEfforts<M extends Model> = Extract<ModelConfig, {name: M}>['reasoningEfforts']
type ReasoningEffort<M extends Model> = ReasoningEfforts<M>[number]
type ModelVariant<M extends Model = Model> = M extends Model
  ? {
      name: M
      reasoningEffort: ReasoningEffort<M>
    }
  : never

const ModelVariantSchema = z.custom<ModelVariant>(value => {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  if (!('name' in value) || typeof value.name !== 'string') {
    return false
  }

  if (!('reasoningEffort' in value) || typeof value.reasoningEffort !== 'string') {
    return false
  }

  return reasoningEffortsByModel.get(value.name)?.has(value.reasoningEffort) ?? false
})

const ModelVariantConfigSchema = z.union([
  z.enum(
    models.map(model => {
      return model.name
    }),
  ),
  z.object({
    name: z.literal(models[0].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[0].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[1].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[1].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[2].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[2].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[3].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[3].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[4].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[4].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[5].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[5].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[6].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[6].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[7].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[7].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[8].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[8].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[9].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[9].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[10].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[10].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[11].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[11].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[12].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[12].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[13].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[13].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[14].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[14].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[15].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[15].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[16].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[16].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[17].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[17].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[18].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[18].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[19].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[19].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[20].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[20].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[21].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[21].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[22].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[22].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[23].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[23].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[24].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[24].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[25].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[25].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[26].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[26].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[27].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[27].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[28].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[28].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[29].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[29].reasoningEfforts))),
  }),
  z.object({
    name: z.literal(models[30].name),
    reasoningEfforts: z.optional(z.array(z.enum(models[30].reasoningEfforts))),
  }),
])

type ModelVariantConfig = z.infer<typeof ModelVariantConfigSchema>

function getModelVariants(input: Array<ModelVariantConfig>): Array<ModelVariant<Model>> {
  return input.flatMap(config => {
    if (typeof config === 'string') {
      return [{name: config, reasoningEffort: config === 'fusion' ? 'standard' : 'medium'}]
    }

    if (!config.reasoningEfforts?.length) {
      return [{name: config.name, reasoningEffort: config.name === 'fusion' ? 'standard' : 'medium'}]
    }

    return config.reasoningEfforts.map(effort => {
      return {name: config.name, reasoningEffort: effort}
    })
  }) as Array<ModelVariant<Model>>
}

export {models, getModelVariants, ModelVariantSchema, ModelVariantConfigSchema}
export type {ModelConfig, Model, ModelVariant, ReasoningEffort, ModelVariantConfig}

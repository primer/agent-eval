import path from 'node:path'
import * as z from 'zod/mini'
import {CheckConfigSchema} from '../check'
import {JudgeConfigSchema} from '../judge'
import type {Host} from '../host'
import {TreatmentSetupSchema} from '../treatment'
import {BASE_IMAGE_BUILD_ARG} from '../sandbox/constants'

const InlineScenarioConfigSchema = z.strictObject({
  name: z.optional(z.string()),
  path: z.string(),
})

type DockerImageConfig =
  | {
      type: 'Reference'
      name: string
    }
  | {
      type: 'Build'
      dockerfile: string
      context: string
      args: Readonly<Record<string, string>>
    }

const DefaultDockerImageConfig = {
  type: 'Default',
} as const

// Drops undefined values so configs can pass optional environment variables,
// for example `args: {NPM_REGISTRY: process.env.NPM_REGISTRY}`
function parseBuildArgs(args: Record<string, string | undefined>): Readonly<Record<string, string>> {
  const parsed: Record<string, string> = {}

  for (const [key, value] of Object.entries(args)) {
    if (value !== undefined) {
      parsed[key] = value
    }
  }

  return parsed
}

const DockerImageConfigInputSchema = z.pipe(
  z.optional(
    z.union([
      z.string(),
      z.object({
        name: z.string(),
      }),
      z.object({
        dockerfile: z.string(),
        context: z._default(z.string(), '.'),
        args: z._default(
          z.record(z.string(), z.optional(z.string())).check(
            z.refine(
              args => {
                return !Object.hasOwn(args, BASE_IMAGE_BUILD_ARG)
              },
              {
                message: `${BASE_IMAGE_BUILD_ARG} is provided by agent-eval and cannot be set in image args`,
              },
            ),
          ),
          {},
        ),
      }),
    ]),
  ),
  z.transform(image => {
    if (image === undefined) {
      return image
    }

    if (typeof image === 'string') {
      return {
        type: 'Reference',
        name: image,
        context: '.',
      } as const
    }

    if ('name' in image) {
      return {
        type: 'Reference',
        name: image.name,
      } as const
    }

    return {
      type: 'Build',
      dockerfile: image.dockerfile,
      context: image.context,
      args: parseBuildArgs(image.args),
    } as const
  }),
)

const ScenarioConfigSchema = z.object({
  description: z.optional(z.string()),
  prompt: z.string(),
  tags: z._default(z.array(z.string()), []),
  checks: z._default(z.array(CheckConfigSchema), []),
  judges: z._default(z.array(JudgeConfigSchema), []),
  image: DockerImageConfigInputSchema,
  setup: z.optional(TreatmentSetupSchema),
})

type ScenarioConfig = z.infer<typeof ScenarioConfigSchema>

function parseScenarioConfig(host: Host, scenarioDirectory: string, input: unknown): ScenarioConfig {
  const schema = z.extend(ScenarioConfigSchema, {
    image: z.pipe(
      DockerImageConfigInputSchema,
      z.transform((image, ctx) => {
        if (image === undefined) {
          return image
        }

        if (image.type === 'Reference') {
          return image
        }

        const dockerfile = path.isAbsolute(image.dockerfile)
          ? image.dockerfile
          : path.resolve(scenarioDirectory, image.dockerfile)
        if (!host.fs.existsSync(dockerfile)) {
          ctx.issues.push({
            code: 'custom',
            message: `Dockerfile does not exist: ${image.dockerfile}`,
            input: image.dockerfile,
          })
          return z.NEVER
        }

        const context = path.isAbsolute(image.context) ? image.context : path.resolve(scenarioDirectory, image.context)
        if (!host.fs.existsSync(context)) {
          ctx.issues.push({
            code: 'custom',
            message: `Docker context directory does not exist: ${image.context}`,
            input: image.context,
          })
          return z.NEVER
        }

        return {
          type: 'Build',
          dockerfile,
          context,
          args: image.args,
        } as const
      }),
    ),
  })
  return schema.parse(input)
}

const DockerImageConfigSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('Reference'),
    name: z.string(),
  }),
  z.object({
    type: z.literal('Build'),
    dockerfile: z.string(),
    context: z.string(),
    args: z._default(z.readonly(z.record(z.string(), z.string())), {}),
  }),
]) satisfies z.ZodMiniType<DockerImageConfig>

type ScenarioConfigModule = {
  default?: unknown
}

function defineConfig(config: z.input<typeof ScenarioConfigSchema>): ScenarioConfig {
  return ScenarioConfigSchema.parse(config)
}

export {
  DefaultDockerImageConfig,
  DockerImageConfigSchema,
  InlineScenarioConfigSchema,
  ScenarioConfigSchema,
  defineConfig,
  parseScenarioConfig,
}
export type {ScenarioConfig, ScenarioConfigModule, DockerImageConfig}

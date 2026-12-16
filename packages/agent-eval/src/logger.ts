import {AsyncLocalStorage, type RunScope} from 'node:async_hooks'
import process from 'node:process'
import pino, {type LogFn} from 'pino'
import pretty from 'pino-pretty'
import * as z from 'zod/mini'

const logFormats = ['pretty', 'json'] as const

const LogFormatSchema = z._default(z.enum(logFormats), 'pretty')

type LogFormat = z.infer<typeof LogFormatSchema>

function parseLogFormat(value: string | undefined): LogFormat {
  const result = LogFormatSchema.safeParse(value === '' ? undefined : value)
  if (!result.success) {
    throw new Error(`Invalid AGENT_EVAL_LOG_FORMAT "${value}". Expected one of: ${logFormats.join(', ')}`)
  }
  return result.data
}

const stream = []

if (parseLogFormat(process.env.AGENT_EVAL_LOG_FORMAT) === 'pretty') {
  stream.push(
    pretty({
      colorize: true,
    }),
  )
}

export const levels = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const

// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- Preserve a public name for portable declarations.
export interface Logger extends pino.Logger {}

const logger: Logger = pino(
  {
    base: undefined,
    level: 'info',
    timestamp: false,
    enabled: process.env.NODE_ENV !== 'test',
  },
  ...stream,
)

type LoggerContext = {
  logger: Logger
}

const DefaultLoggerContext: LoggerContext = {
  logger,
}

const contexts = new AsyncLocalStorage<LoggerContext>({
  defaultValue: DefaultLoggerContext,
})

function getLogger(): LoggerContext {
  return contexts.getStore() ?? DefaultLoggerContext
}

function withLogger<T>(context: LoggerContext, callback: () => T): T {
  return contexts.run(context, callback)
}

const trace: LogFn = (...args: Parameters<LogFn>): void => {
  const {logger} = getLogger()
  logger.trace(...args)
}

const debug: LogFn = (...args: Parameters<LogFn>): void => {
  const {logger} = getLogger()
  logger.debug(...args)
}

const info: LogFn = (...args: Parameters<LogFn>): void => {
  const {logger} = getLogger()
  logger.info(...args)
}

const warn: LogFn = (...args: Parameters<LogFn>): void => {
  const {logger} = getLogger()
  logger.warn(...args)
}

const error: LogFn = (...args: Parameters<LogFn>): void => {
  const {logger} = getLogger()
  logger.error(...args)
}

const fatal: LogFn = (...args: Parameters<LogFn>): void => {
  const {logger} = getLogger()
  logger.fatal(...args)
}

function span(bindings: pino.Bindings): RunScope {
  return contexts.withScope({
    logger: getLogger().logger.child(bindings),
  })
}

export {getLogger, withLogger, logger, parseLogFormat, trace, debug, info, warn, error, fatal, span}
export type {LogFormat}

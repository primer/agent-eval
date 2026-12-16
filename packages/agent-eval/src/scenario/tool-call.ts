import {isMessageType} from '../copilot-cli'
import type {CheckConfig, DirectCheckConfigRun} from '../check'

type ToolCallCheckOptions = {
  name: string
  toolName: string
  matchArguments?: Record<string, string>
}

function matchesArguments(actual: unknown, expected: Record<string, string>): boolean {
  if (Object.keys(expected).length === 0) {
    return true
  }

  if (typeof actual === 'string') {
    try {
      actual = JSON.parse(actual)
    } catch {
      return false
    }
  }

  if (typeof actual !== 'object' || actual === null || Array.isArray(actual)) {
    return false
  }

  const actualArguments = new Map(Object.entries(actual))
  return Object.entries(expected).every(([key, value]) => {
    return actualArguments.has(key) && actualArguments.get(key) === value
  })
}

function createToolCallCheck({
  name,
  toolName,
  matchArguments = {},
}: ToolCallCheckOptions): Omit<CheckConfig, 'run'> & {run: DirectCheckConfigRun} {
  return {
    name,
    files: [],
    async run({messages}) {
      if (!messages) {
        throw new Error('Tool call check requires session messages')
      }

      const called = messages.some(message => {
        return (
          isMessageType(message, 'tool.execution_start') &&
          message.data.toolName === toolName &&
          matchesArguments(message.data.arguments, matchArguments)
        )
      })

      return {
        outcomes: [
          {
            type: 'outcome',
            id: 'tool-called',
            status: called ? 'passed' : 'failed',
            annotations: [
              {
                message: called
                  ? `Tool "${toolName}" was requested`
                  : Object.keys(matchArguments).length > 0
                    ? `No call to tool "${toolName}" matched the required arguments`
                    : `Tool "${toolName}" was not requested`,
              },
            ],
          },
        ],
      }
    },
  }
}

export {createToolCallCheck}
export type {ToolCallCheckOptions}

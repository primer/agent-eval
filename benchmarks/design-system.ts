import fs from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {defineConfig} from '@primer/agent-eval/benchmark'

const store = fileURLToPath(new URL('../node_modules/.pnpm', import.meta.url))
const destination = '/home/node/.primer-mcp/node_modules/.pnpm'

// Find the pnpm store entries that @primer/mcp needs at runtime. Each entry
// keeps relative symlinks to its sibling entries, so copying only these
// entries is enough to run the server in the sandbox.
async function getStoreEntries(): Promise<Set<string>> {
  const entries = new Set<string>()
  const pending = [fileURLToPath(new URL('../node_modules/@primer/mcp', import.meta.url))]

  while (pending.length > 0) {
    const packagePath = await fs.realpath(pending.pop()!)
    const [entry] = path.relative(store, packagePath).split(path.sep)
    if (!entry || entries.has(entry)) {
      continue
    }
    entries.add(entry)

    const modules = path.join(store, entry, 'node_modules')
    for (const name of await fs.readdir(modules)) {
      if (name.startsWith('@')) {
        for (const scoped of await fs.readdir(path.join(modules, name))) {
          pending.push(path.join(modules, name, scoped))
        }
      } else {
        pending.push(path.join(modules, name))
      }
    }
  }

  return entries
}

export const benchmark = defineConfig({
  name: 'Design System',
  description: 'Benchmark the performance of agents with different design system tasks.',
  models: ['gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'claude-opus-5.5', 'claude-sonnet-5'],
  async setup({sandbox}) {
    // Copy the workspace-installed Primer MCP server instead of installing it
    // in the sandbox, which cannot reach authenticated package feeds.
    // https://github.com/primer/agent-eval/issues/559
    for (const entry of await getStoreEntries()) {
      await sandbox.copy(path.join(store, entry), `${destination}/${entry}`)
    }

    const server = await fs.realpath(fileURLToPath(new URL('../node_modules/@primer/mcp', import.meta.url)))
    await sandbox.addMcpServer('primer', {
      type: 'local',
      command: 'node',
      args: [`${destination}/${path.relative(store, server).split(path.sep).join('/')}/bin/mcp.js`],
      tools: ['*'],
    })
  },
  capabilities: [
    {
      name: 'Uses appropriate components by default',
      scenarios: ['001-agent-uses-button-from-primer', '003-agent-uses-form-from-primer'],
    },
    {
      name: 'Uses Octicons by default for iconography',
      scenarios: ['002-agent-uses-octicon-from-primer'],
    },
    {
      name: 'Sets up new projects with Primer',
      scenarios: ['004-agent-setup-nextjs', '005-agent-enables-theme-switching'],
    },
    // {
    //   name: 'Infers correct component based on usage',
    //   scenarios: ['007-agent-infers-billing-banner', '008-agent-infers-action-menu'],
    // },
    // {
    //   name: 'Composes components correctly',
    //   scenarios: [],
    // },
    // {
    //   name: 'Uses documented component APIs',
    //   scenarios: [],
    // },
    // {
    //   name: 'Uses tokens',
    //   scenarios: [
    //     '009-agent-uses-layout-and-color-tokens',
    //     '010-agent-uses-typography-tokens',
    //     '011-agent-uses-motion-tokens',
    //   ],
    // },
    // {
    //   name: 'Infers correct token based on usage',
    //   scenarios: ['012-agent-infers-status-tokens', '013-agent-infers-compact-control-tokens'],
    // },
    // {
    //   name: 'Uses icons',
    //   scenarios: ['002-agent-uses-octicon-from-primer', '014-agent-replaces-custom-icons-with-octicons'],
    // },
    // {
    //   name: 'Infers correct icon based on usage',
    //   scenarios: ['015-agent-infers-copy-icon'],
    // },
    // {
    //   name: 'Uses UI patterns',
    //   scenarios: [
    //     '003-agent-uses-form-from-primer',
    //     '016-agent-uses-loading-and-empty-state-patterns',
    //     '017-agent-uses-confirmation-pattern',
    //     '018-agent-uses-filter-pattern',
    //   ],
    // },
    // {
    //   name: 'Implements navigation patterns',
    //   scenarios: [],
    // },
    // {
    //   name: 'Applies accessibility guidance',
    //   scenarios: [],
    // },
    // {
    //   name: 'Builds responsive interfaces',
    //   scenarios: [],
    // },
    // {
    //   name: 'Handles interaction states',
    //   scenarios: [],
    // },
    // {
    //   name: 'Uses utilities',
    //   scenarios: ['019-agent-uses-dismissal-utilities', '020-agent-uses-resize-observer-utility'],
    // },
    // {
    //   name: 'Extends the design system safely',
    //   scenarios: [],
    // },
    // {
    //   name: 'Getting started',
    //   scenarios: ['004-agent-setup-nextjs', '021-agent-sets-up-primer-in-vite'],
    // },
    // {
    //   name: 'Theming',
    //   scenarios: [
    //     '005-agent-enables-theme-switching',
    //     '022-agent-enables-automatic-theming',
    //     '023-agent-adds-theme-switcher',
    //   ],
    // },
    // {
    //   name: 'Supports accessible color modes',
    //   scenarios: [],
    // },
    // {
    //   name: 'Works with TailwindCSS',
    //   scenarios: ['024-agent-sets-up-tailwindcss', '025-agent-uses-tokens-with-tailwindcss'],
    // },
    // {
    //   name: 'Respects component maturity',
    //   scenarios: ['026-agent-avoids-deprecated-notification'],
    // },
  ],
})

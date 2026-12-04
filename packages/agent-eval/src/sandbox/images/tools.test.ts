import fs from 'node:fs/promises'
import {createRequire} from 'node:module'
import path from 'node:path'
import {expect, test, vi} from 'vitest'
import * as z from 'zod/mini'
import {buildImage} from '../../docker'
import {getToolsImageBuild} from './tools'

vi.mock('../../docker', async importOriginal => {
  const original = await importOriginal<typeof import('../../docker')>()
  return {
    ...original,
    buildImage: vi.fn<typeof original.buildImage>(async (_context, options) => {
      return {
        tagName: options.t ?? '',
      }
    }),
  }
})

const CopilotSdkPackageSchema = z.object({
  name: z.literal('@microsoft/copilot-sdk'),
  copilotCliVersion: z.string(),
})

async function getCopilotSdkPairedCliVersion(): Promise<string> {
  const entry = createRequire(import.meta.url).resolve('@microsoft/copilot-sdk')
  const packageJsonPath = path.join(path.dirname(entry), '..', '..', 'package.json')
  const pkg = CopilotSdkPackageSchema.parse(JSON.parse(await fs.readFile(packageJsonPath, 'utf8')))
  return pkg.copilotCliVersion
}

test('installs the Copilot CLI version that the bundled Copilot SDK is paired with', async () => {
  await getToolsImageBuild()

  expect(buildImage).toHaveBeenCalledOnce()
  const [, options] = vi.mocked(buildImage).mock.calls[0]!
  expect(options.buildargs).toMatchObject({
    COPILOT_CLI_VERSION: await getCopilotSdkPairedCliVersion(),
  })
})

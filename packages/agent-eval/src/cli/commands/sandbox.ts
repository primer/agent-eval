import path from 'node:path'
import {defineCommand} from 'citty'
import {saveImage} from '../../docker'
import {info} from '../../logger'
import {DEFAULT_DOCKER_IMAGE} from '../../sandbox/constants'
import {getSandboxBaseImage} from '../../sandbox/images/sandbox'

const sandbox = defineCommand({
  meta: {
    name: 'sandbox',
    description: 'Manage sandbox images',
  },
  subCommands: {
    image: defineCommand({
      meta: {
        name: 'image',
      },
      subCommands: {
        build: defineCommand({
          meta: {
            name: 'build',
            description: 'Build the shared sandbox base image, optionally saving it for `docker load`',
          },
          args: {
            'base-image': {
              type: 'string',
              description: 'The Node.js image to build the sandbox base from',
              default: DEFAULT_DOCKER_IMAGE,
            },
            output: {
              type: 'string',
              description: 'Write the image to this path as a tarball that `docker load` accepts',
            },
          },
          async run({args}) {
            const image = await getSandboxBaseImage({
              baseImage: args['base-image'],
            })
            info('Sandbox base image: %s', image.tagName)

            if (args.output !== undefined) {
              const outputPath = path.resolve(args.output)
              await saveImage(image, outputPath)
              info('Saved %s to %s', image.tagName, outputPath)
            }
          },
        }),
      },
    }),
  },
})

export {sandbox}

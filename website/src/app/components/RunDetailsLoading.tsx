'use client'

import {ImageIcon} from '@primer/octicons-react'
import {SkeletonBox, Spinner} from '@primer/react'
import {Blankslate} from '@primer/react/experimental'
import type {ReactNode} from 'react'
import type {RunDetails} from '../../run-details'

type ResultTab = 'walkthrough' | 'checks' | 'judges' | 'transcript' | 'insights'
type RunResult = Pick<RunDetails['results'][number], 'walkthroughPreview'>

function BrowserFrame({children}: {children: ReactNode}) {
  return (
    <div className="border border-default rounded-md overflow-hidden w-full">
      <div className="bg-muted border-b border-default flex gap-2 p-3" aria-hidden="true">
        <span className="bg-danger-emphasis rounded-full size-3" />
        <span className="bg-attention-emphasis rounded-full size-3" />
        <span className="bg-success-emphasis rounded-full size-3" />
      </div>
      {children}
    </div>
  )
}

function MediaLoading({label}: {label: string}) {
  return (
    <div className="aspect-[8/5] w-full bg-muted flex items-center justify-center" role="status">
      <Spinner srText={`Loading ${label}`} />
    </div>
  )
}

function NoWalkthrough() {
  return (
    <Blankslate border>
      <Blankslate.Visual>
        <ImageIcon size="medium" />
      </Blankslate.Visual>
      <Blankslate.Heading as="h3">No UI walkthrough</Blankslate.Heading>
      <Blankslate.Description>No UI walkthrough was recorded for this scenario.</Blankslate.Description>
    </Blankslate>
  )
}

function RunDetailsLoading({tab, result}: {tab: ResultTab; result: RunResult}) {
  if (tab === 'walkthrough') {
    const preview = result.walkthroughPreview
    if (preview.count === 0) {
      return <NoWalkthrough />
    }
    if (preview.type === 'Video') {
      return (
        <div className="border border-default rounded-md overflow-hidden w-full max-w-4xl">
          <MediaLoading label="video details" />
        </div>
      )
    }
    return (
      <div className="w-full max-w-4xl">
        <BrowserFrame>
          <MediaLoading label="walkthrough image 1" />
        </BrowserFrame>
      </div>
    )
  }

  return (
    <div className={`min-h-64 ${tab === 'transcript' ? 'max-w-4xl' : ''}`} role="status">
      <span className="sr-only">Loading {tab}...</span>
      <div className="flex flex-col gap-4" aria-hidden="true">
        {Array.from({length: 3}, (_, index) => {
          return (
            <div className="flex gap-3" key={index}>
              <div
                className={`flex-1 flex flex-col gap-3 ${
                  tab === 'transcript'
                    ? index === 0
                      ? 'max-w-[85%] ml-auto bg-muted rounded-xl p-4'
                      : 'py-2'
                    : 'border border-default rounded-md p-4'
                }`}
              >
                <SkeletonBox height={16} width="35%" />
                <SkeletonBox height={12} width="90%" />
                {tab !== 'checks' ? <SkeletonBox height={12} width="70%" /> : null}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export {BrowserFrame, MediaLoading, NoWalkthrough, RunDetailsLoading}
export type {ResultTab}

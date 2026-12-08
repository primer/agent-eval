'use client'

import {FileDirectoryIcon, FileIcon} from '@primer/octicons-react'
import {Blankslate} from '@primer/react/experimental'
import {TreeView} from '@primer/react'
import {useId, useState} from 'react'
import type {FilePreviewReference} from '../../file-preview'
import type {WorkspaceEntry, WorkspaceFile, WorkspaceFiles} from '../../workspace-files'
import {FilePreview} from './FilePreview'
import styles from './FileExplorer.module.css'

function FileExplorer({workspace}: {workspace: WorkspaceFiles<FilePreviewReference>}) {
  const [selectedFile, setSelectedFile] = useState<WorkspaceFile<FilePreviewReference> | null>(null)
  const id = useId()

  if (workspace.type === 'unavailable') {
    return <p className="m-0 text-muted">{workspace.reason}</p>
  }

  function renderEntry(entry: WorkspaceEntry<FilePreviewReference>) {
    if (entry.type === 'directory') {
      return (
        <TreeView.Item id={`${id}-${encodeURIComponent(entry.path)}`} key={entry.path}>
          <TreeView.LeadingVisual>
            <TreeView.DirectoryIcon />
          </TreeView.LeadingVisual>
          {entry.name}
          <TreeView.SubTree>{entry.children.map(renderEntry)}</TreeView.SubTree>
        </TreeView.Item>
      )
    }

    return (
      <TreeView.Item
        current={selectedFile?.path === entry.path}
        id={`${id}-${encodeURIComponent(entry.path)}`}
        key={entry.path}
        onSelect={() => {
          setSelectedFile(entry)
        }}
      >
        <TreeView.LeadingVisual>
          <FileIcon />
        </TreeView.LeadingVisual>
        {entry.name}
      </TreeView.Item>
    )
  }

  if (workspace.entries.length === 0) {
    return (
      <Blankslate border>
        <Blankslate.Visual>
          <FileDirectoryIcon size="medium" />
        </Blankslate.Visual>
        <Blankslate.Heading as="h3">No files</Blankslate.Heading>
        <Blankslate.Description>No files are available in the generated workspace.</Blankslate.Description>
      </Blankslate>
    )
  }

  return (
    <div>
      {workspace.truncated ? (
        <p className="mt-0 text-muted">The file tree is limited to 2,000 entries and 50 directory levels.</p>
      ) : null}
      <div className={styles.explorer}>
        <div className={styles.tree}>
          <TreeView aria-label="Generated workspace files">{workspace.entries.map(renderEntry)}</TreeView>
        </div>
        <section aria-label="File preview" className={styles.preview}>
          {selectedFile ? (
            <>
              <header className={styles.header}>
                <h3 className="text-body-medium m-0 break-all">{selectedFile.path}</h3>
                <span className="text-caption text-muted whitespace-nowrap">
                  {selectedFile.size.toLocaleString('en-US')} bytes
                </span>
              </header>
              <FilePreview file={selectedFile} key={selectedFile.path} />
            </>
          ) : null}
        </section>
      </div>
    </div>
  )
}

export {FileExplorer}

import { useState } from 'react'
import type { AgentTeamMemberId, AgentTeamMemberMemoryNode, AgentTeamMemberMemoryTree } from '@contexera/dsh-agent-team/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { Button, FileTypeIcon, IconChevronDownOutlineRegular, IconFolderCloseRegular, IconFolderOpenRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TeamSidebarProps } from './slots.ts'
import css from './sidebar.module.css'

type MemoryBody =
  | { readonly kind: 'loading'; readonly path: string }
  | { readonly kind: 'found'; readonly path: string; readonly text: string; readonly truncated: boolean; readonly byteSize: number }
  | { readonly kind: 'refused'; readonly path: string; readonly message: string }

export function MemberMemoryTree({ workspaceId, memberId, memberMemory, memberMemoryFile, t }: {
  readonly workspaceId: WorkspaceId
  readonly memberId: AgentTeamMemberId
  readonly memberMemory: TeamSidebarProps['memberMemory']
  readonly memberMemoryFile: TeamSidebarProps['memberMemoryFile']
  readonly t: TeamSidebarProps['t']
}) {
  const [open, setOpen] = useState(false)
  const [tree, setTree] = useState<AgentTeamMemberMemoryTree | undefined>(undefined)
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(false)
  const [selected, setSelected] = useState<AgentTeamMemberMemoryNode>()
  const [body, setBody] = useState<MemoryBody>()

  const load = () => {
    setLoading(true)
    setFailed(false)
    void memberMemory({ workspaceId, memberId }).then(result => {
      setLoading(false)
      if (result.ok) setTree(result.value)
      else setFailed(true)
    }, () => {
      setLoading(false)
      setFailed(true)
    })
  }

  const toggle = () => {
    const next = !open
    setOpen(next)
    if (next && tree === undefined && !loading) load()
  }

  const refusalOf = (reason: string): string => reason === 'path'
    ? t('memberMemoryRefusedOutside')
    : reason === 'symlink'
      ? t('memberMemoryRefusedSymlink')
      : reason === 'hard-link'
        ? t('memberMemoryRefusedHardLink')
      : reason === 'credential'
        ? t('memberMemoryRefusedCredential')
        : reason === 'encoding'
          ? t('memberMemoryRefusedEncoding')
          : t('memberMemoryRefusedOther', {
            reason: t(reason === 'directory' ? 'memberMemoryRefusedDirectory' : reason === 'missing' ? 'memberMemoryRefusedMissing' : 'memberMemoryRefusedUnreadable'),
          })
  const select = (node: AgentTeamMemberMemoryNode): void => {
    setSelected(node)
    if (node.kind !== 'file') {
      setBody(undefined)
      return
    }
    setBody({ kind: 'loading', path: node.path })
    void memberMemoryFile({ workspaceId, memberId, path: node.path }).then(result => {
      if (!result.ok) {
        setBody({ kind: 'refused', path: node.path, message: refusalOf('unreadable') })
        return
      }
      setBody(result.value.kind === 'found'
        ? { kind: 'found', path: node.path, text: result.value.text, truncated: result.value.truncated, byteSize: result.value.byteSize }
        : { kind: 'refused', path: node.path, message: refusalOf(result.value.reason) })
    }, () => {
      setBody({ kind: 'refused', path: node.path, message: refusalOf('unreadable') })
    })
  }
  const count = tree === undefined ? undefined : tree.entries.length
  const label = count === undefined ? t('memberMemorySection') : t('memberMemoryCount', { count })
  return (
    <div className={css.memoryBlock} data-member-memory="">
      <Button variant="ghost" size="sm" className={css.memoryToggle} aria-expanded={open} onClick={toggle}>
        <IconChevronDownOutlineRegular size={12} className={open ? css.memoryChevronOpen : css.memoryChevron} />
        <span>{label}</span>
      </Button>
      {open && (
        loading
          ? <p className={css.memoryNote} role="status">{t('memberMemoryLoading')}</p>
          : failed
            ? <p className={css.memoryNote} role="status">{t('memberMemoryUnavailable')}</p>
            : tree === undefined || tree.entries.length === 0
              ? <p className={css.memoryNote}>{t('memberMemoryEmpty')}</p>
              : <ul className={css.memoryTree}>
                {tree.entries.map(node => <MemoryNode key={node.path} node={node} selected={selected} onSelect={select} t={t} />)}
              </ul>
      )}
      {open && tree !== undefined && tree.truncated && <p className={css.memoryNote}>{t('memberMemoryTruncated')}</p>}
      {open && selected !== undefined && <dl className={css.memoryMeta} data-member-memory-meta="">
        <dt>{t('memberMemoryMetaPath')}</dt><dd data-member-memory-meta-path="">{selected.path}</dd>
        <dt>{t('memberMemoryMetaKind')}</dt><dd>{t(selected.kind === 'dir' ? 'memberMemoryKindDir' : selected.kind === 'file' ? 'memberMemoryKindFile' : 'memberMemoryKindSymlink')}</dd>
        <dt>{t('memberMemoryMetaSize')}</dt><dd data-member-memory-meta-size="">{t('memberMemoryMetaBytes', { bytes: selected.size })}</dd>
        <dt>{t('memberMemoryMetaModified')}</dt><dd data-member-memory-meta-mtime="">{selected.mtime}</dd>
        {selected.kind === 'symlink' && <><dt>{t('memberMemoryMetaTarget')}</dt><dd data-member-memory-meta-target="">{selected.target}</dd></>}
      </dl>}
      {body !== undefined && body.path === selected?.path && <>
        <p className={css.memoryNote}>{t('memberMemoryBody')}</p>
        {body.kind === 'loading' && <p className={css.memoryNote} role="status">{t('memberMemoryBodyLoading')}</p>}
        {body.kind === 'refused' && <p className={css.memoryNote} role="status" data-member-memory-body-refused="">{body.message}</p>}
        {body.kind === 'found' && <>
          <pre className={css.memoryBody} data-member-memory-body="">{body.text}</pre>
          {body.truncated && <p className={css.memoryNote}>{t('memberMemoryBodyTruncated', { size: String(body.byteSize) })}</p>}
        </>}
      </>}
    </div>
  )
}

function MemoryNode({ node, selected, onSelect, t }: { readonly node: AgentTeamMemberMemoryNode; readonly selected: AgentTeamMemberMemoryNode | undefined; readonly onSelect: (node: AgentTeamMemberMemoryNode) => void; readonly t: TeamSidebarProps['t'] }) {
  if (node.kind === 'symlink') {
    return (
      <li className={css.memoryItem} data-member-memory-node="" data-member-memory-kind="symlink">
        <button type="button" className={css.memoryPick} aria-selected={selected?.path === node.path} onClick={() => { onSelect(node) }}>
          <span className={css.memoryGlyph} aria-hidden="true"><FileTypeIcon path={node.name} size={14} /></span>
          <span className={css.memoryName}>{node.name}</span>
          <span className={css.memoryTarget}>{t('memberMemoryLink', { target: node.target })}</span>
        </button>
      </li>
    )
  }
  if (node.kind === 'file') {
    return (
      <li className={css.memoryItem} data-member-memory-node="" data-member-memory-kind="file">
        <button type="button" className={css.memoryPick} aria-selected={selected?.path === node.path} onClick={() => { onSelect(node) }}>
          <span className={css.memoryGlyph} aria-hidden="true"><FileTypeIcon path={node.name} size={14} /></span>
          <span className={css.memoryName}>{node.name}</span>
        </button>
      </li>
    )
  }
  return (
    <li className={css.memoryItem} data-member-memory-node="" data-member-memory-kind="dir">
      {node.children.length === 0
        ? <span className={css.memoryGlyph} aria-hidden="true"><IconFolderCloseRegular size={14} /></span>
        : <details className={css.memoryFolder}>
          <summary className={css.memorySummary}>
            <span className={css.memoryGlyph} aria-hidden="true"><IconFolderOpenRegular size={14} /></span>
            <span className={css.memoryName}>{node.name}</span>
          </summary>
          <ul className={css.memoryTree}>
            {node.children.map(child => <MemoryNode key={child.path} node={child} selected={selected} onSelect={onSelect} t={t} />)}
          </ul>
        </details>}
      {node.children.length === 0 && <span className={css.memoryName}>{node.name}</span>}
    </li>
  )
}

import { useEffect, useState } from 'react'
import type { AgentTeamMemberId, AgentTeamMemberMemoryNode, AgentTeamMemberMemoryTree } from '@contexera/dsh-agent-team/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { FileTypeIcon, IconChevronDownOutlineRegular, IconFolderCloseRegular, IconFolderOpenRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { MemoryPath } from './MemoryPath.tsx'
import type { TeamSidebarProps } from './slots.ts'
import css from './sidebar.module.css'

type MemoryBody =
  | { readonly kind: 'loading'; readonly path: string }
  | { readonly kind: 'found'; readonly path: string; readonly text: string; readonly truncated: boolean; readonly byteSize: number }
  | { readonly kind: 'refused'; readonly path: string; readonly message: string }

function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = Math.round(bytes / 1024)
  if (kb < 1024) return `${kb} KB`
  const mb = bytes / 1024 / 1024
  return mb < 1024 ? `${mb.toFixed(1)} MB` : `${(mb / 1024).toFixed(1)} GB`
}

function stampLabel(instant: string): string {
  const at = new Date(instant)
  if (Number.isNaN(at.getTime())) return '—'
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`
}

export function MemberMemoryTree({ workspaceId, memberId, memberMemory, memberMemoryFile, t }: {
  readonly workspaceId: WorkspaceId
  readonly memberId: AgentTeamMemberId
  readonly memberMemory: TeamSidebarProps['memberMemory']
  readonly memberMemoryFile: TeamSidebarProps['memberMemoryFile']
  readonly t: TeamSidebarProps['t']
}) {
  const [tree, setTree] = useState<AgentTeamMemberMemoryTree | undefined>(undefined)
  const [failed, setFailed] = useState(false)
  const [selected, setSelected] = useState<AgentTeamMemberMemoryNode>()
  const [body, setBody] = useState<MemoryBody>()
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())

  useEffect(() => {
    let live = true
    void memberMemory({ workspaceId, memberId }).then(result => {
      if (!live) return
      if (!result.ok) {
        setFailed(true)
        return
      }
      setTree(result.value)
      const opening = result.value.entries.find(node => node.kind === 'file' && node.path === 'memory.md')
      if (opening !== undefined) select(opening)
    }, () => {
      if (live) setFailed(true)
    })
    return () => { live = false }
  }, [memberId, memberMemory, workspaceId])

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

  const toggle = (node: AgentTeamMemberMemoryNode): void => {
    setExpanded(current => {
      const next = new Set(current)
      if (next.has(node.path)) next.delete(node.path)
      else next.add(node.path)
      return next
    })
  }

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

  return (
    <div className={css.memoryPanes} data-member-memory="">
      <section className={css.memoryTreePane} aria-label={t('memberMemoryTreeLabel')} data-memory-tree-pane="">
        {failed
          ? <p className={css.memoryNote} role="status">{t('memberMemoryUnavailable')}</p>
          : tree === undefined
            ? <p className={css.memoryNote} role="status">{t('memberMemoryLoading')}</p>
            : tree.entries.length === 0
              ? <p className={css.memoryNote}>{t('memberMemoryEmpty')}</p>
              : <ul className={css.memoryTree}>
                {tree.entries.map(node => (
                  <MemoryNode key={node.path} node={node} selected={selected} expanded={expanded} onToggle={toggle} onSelect={select} t={t} />
                ))}
              </ul>}
        {tree !== undefined && tree.truncated && <p className={css.memoryNote}>{t('memberMemoryTruncated')}</p>}
      </section>
      <section className={css.memoryContentPane} aria-label={t('memberMemoryBodyLabel')} data-memory-content-pane="">
        {selected === undefined
          ? <p className={css.memoryNote}>{t('memberMemoryBodyEmpty')}</p>
          : <>
            <div className={css.memoryMeta} data-member-memory-meta="">
              <MemoryPath path={selected.path} />
              <span className={css.memoryMetaSize} data-member-memory-meta-size="">{sizeLabel(selected.size)}</span>
              <time className={css.memoryMetaTime} data-member-memory-meta-mtime="" dateTime={selected.mtime}>{stampLabel(selected.mtime)}</time>
            </div>
            {selected.kind === 'dir' && <p className={css.memoryNote}>{t('memberMemoryBodyEmpty')}</p>}
            {body !== undefined && body.path === selected.path && <>
              {body.kind === 'loading' && <p className={css.memoryNote} role="status">{t('memberMemoryBodyLoading')}</p>}
              {body.kind === 'refused' && <p className={css.memoryNote} role="status" data-member-memory-body-refused="">{body.message}</p>}
              {body.kind === 'found' && <>
                <pre className={css.memoryBody} data-member-memory-body="">{body.text}</pre>
                {body.truncated && <p className={css.memoryNote}>{t('memberMemoryBodyTruncated', { size: String(body.byteSize) })}</p>}
              </>}
            </>}
          </>}
      </section>
    </div>
  )
}

function MemoryNode({ node, selected, expanded, onToggle, onSelect, t }: {
  readonly node: AgentTeamMemberMemoryNode
  readonly selected: AgentTeamMemberMemoryNode | undefined
  readonly expanded: ReadonlySet<string>
  readonly onToggle: (node: AgentTeamMemberMemoryNode) => void
  readonly onSelect: (node: AgentTeamMemberMemoryNode) => void
  readonly t: TeamSidebarProps['t']
}) {
  if (node.kind === 'dir') {
    const open = expanded.has(node.path)
    return (
      <li className={css.memoryItem} data-member-memory-node="" data-member-memory-kind="dir" data-member-memory-path={node.path}>
        <button type="button" className={css.memoryPick} aria-expanded={open} aria-label={open ? t('memberMemoryCollapse', { name: node.name }) : t('memberMemoryExpand', { name: node.name })} onClick={() => { onToggle(node) }}>
          <span className={css.memoryGlyph} aria-hidden="true">
            <IconChevronDownOutlineRegular size={12} className={open ? css.memoryChevronOpen : css.memoryChevron} />
          </span>
          <span className={css.memoryGlyph} aria-hidden="true">{open ? <IconFolderOpenRegular size={14} /> : <IconFolderCloseRegular size={14} />}</span>
          <span className={css.memoryName}>{node.name}</span>
          <span className={css.memoryCount}>{t('memberMemoryDirCount', { count: node.children.length })}</span>
        </button>
        {open && node.children.length > 0 && <ul className={css.memoryTree}>
          {node.children.map(child => (
            <MemoryNode key={child.path} node={child} selected={selected} expanded={expanded} onToggle={onToggle} onSelect={onSelect} t={t} />
          ))}
        </ul>}
      </li>
    )
  }
  if (node.kind === 'symlink') {
    return (
      <li className={css.memoryItem} data-member-memory-node="" data-member-memory-kind="symlink" data-member-memory-path={node.path}>
        <button type="button" className={css.memoryPick} aria-selected={selected?.path === node.path} onClick={() => { onSelect(node) }}>
          <span className={css.memoryGlyph} aria-hidden="true"><FileTypeIcon path={node.name} size={14} /></span>
          <span className={css.memoryName}>{node.name}</span>
          <span className={css.memoryTarget}>{t('memberMemoryLink', { target: node.target })}</span>
        </button>
      </li>
    )
  }
  return (
    <li className={css.memoryItem} data-member-memory-node="" data-member-memory-kind="file" data-member-memory-path={node.path}>
      <button type="button" className={css.memoryPick} aria-selected={selected?.path === node.path} onClick={() => { onSelect(node) }}>
        <span className={css.memoryGlyph} aria-hidden="true"><FileTypeIcon path={node.name} size={14} /></span>
        <span className={css.memoryName}>{node.name}</span>
      </button>
    </li>
  )
}

import css from './sidebar.module.css'

export function shownMemoryPath(path: string): string {
  const segments = path.split('/')
  return segments.length <= 3 ? path : `…/${segments.slice(-3).join('/')}`
}

/** One line for the reader, the whole path for the pointer: the tail stays visible even when the text still overflows. */
export function MemoryPath({ path }: { readonly path: string }) {
  return (
    <span className={css.memoryMetaPath} title={path} data-member-memory-path="">
      <span className={css.memoryMetaPathText}>{shownMemoryPath(path)}</span>
    </span>
  )
}

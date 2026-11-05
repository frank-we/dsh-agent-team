import { useRef, useState } from 'react'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'

export function useEditDialogSave<Request>({ save, onCommitted, onClose }: {
  readonly save: (request: Request) => Promise<RemoteResult<unknown>>
  readonly onCommitted: () => Promise<void> | void
  /**
   * Closing is the caller's policy, not this hook's: a save whose outcome the dialog still has to show (a target whose
   * echo and application states are the point) leaves this out and stays open.
   */
  readonly onClose?: () => void
}): {
  readonly saving: boolean
  readonly error: string | undefined
  /** `build` receives the still-pending request, so a retry of an unchanged form re-mints nothing; anything else starts a new operation. */
  readonly save: (build: (previous: Request | undefined) => Request) => Promise<void>
  readonly invalidate: () => void
} {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const pendingRequest = useRef<Request>()
  const submit = async (build: (previous: Request | undefined) => Request): Promise<void> => {
    const request = build(pendingRequest.current)
    pendingRequest.current = request
    setSaving(true)
    setError(undefined)
    try {
      const result = await save(request)
      if (result.ok) {
        pendingRequest.current = undefined
        await onCommitted()
        onClose?.()
      } else {
        setError(result.error.message)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSaving(false)
    }
  }
  return {
    saving,
    error,
    save: submit,
    invalidate: () => { pendingRequest.current = undefined },
  }
}

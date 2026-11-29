/** Public domain types for the Agent Team Host: ./types/entities.ts (ids, actors, entities), ./types/operations.ts (ledger operation records), ./types/requests-results.ts (receipts, requests, results, views). */
import type { AgentTeamAttachmentId, AgentTeamProjectRef } from './types/entities.ts'

export type * from "./types/entities.ts"
export type * from "./types/operations.ts"
export type * from "./types/requests-results.ts"
export type * from "./types/tool-selection.ts"
export type * from "./types/tool-catalog-contract.ts"
export type * from "./types/binding.ts"
export type * from "./types/errors.ts"
export type * from "./types/memory.ts"
export type * from "./types/profile.ts"
export type * from "./types/profile-application.ts"
export type * from "./types/task-context.ts"

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Read of a cached attachment whose entry is gone (expired or collected): the Client settles on the expired chip instead of retrying. */
    'team/attachment-not-found': { readonly attachmentId: AgentTeamAttachmentId }
    /** A Latest Threads snapshot or cursor the Host cannot honor: damaged signature, foreign Host or ledger, wrong scope or caller, or cursor misuse. The Client drops the old page set and asks for a fresh first page. */
    'team/latest-snapshot-invalid': { readonly projectRef: AgentTeamProjectRef }
    /** The caller no longer holds access to the requested Project or Workspace; the Client clears the list and the update count instead of showing an authorized empty state. */
    'team/latest-access-denied': { readonly projectRef: AgentTeamProjectRef }
    /** The requested Project is archived or otherwise no longer readable; the Client clears the list and surfaces the unavailability along the current navigation. */
    'team/latest-project-unavailable': { readonly projectRef: AgentTeamProjectRef }
  }
}

/**
 * The tool area's description sentence follows the DSH interface language, without touching the model's declaration.
 *
 * Binding is the exact pair — the technical name AND the complete original description — because a catalog row keeps
 * its name while the text behind it may change; a name-only lookup would print one tool's translation over another
 * declaration's rule. Each English value of the dictionary IS the original declaration, so the check compares against
 * the dictionary instead of keeping a second copy of the text that could drift away from it.
 */
import type { AgentTeamToolCatalogOption } from '@contexera/dsh-agent-team/types'
import { en, type TeamKey } from './locales.ts'
import type { TeamSidebarProps } from './slots.ts'

/** Candidate keys per technical name; a name whose current source carries two wordings lists one key per wording. */
const keysByToolName: Readonly<Record<string, readonly TeamKey[]>> = {
  working_directory: ['toolDescriptionWorkingDirectory'],
  read: ['toolDescriptionRead'],
  write: ['toolDescriptionWrite'],
  edit: ['toolDescriptionEdit'],
  glob: ['toolDescriptionGlob'],
  grep: ['toolDescriptionGrep'],
  job_output: ['toolDescriptionJobOutput'],
  job_list: ['toolDescriptionJobList'],
  job_kill: ['toolDescriptionJobKill'],
  skill: ['toolDescriptionSkill'],
  web_search: ['toolDescriptionWebSearch'],
  web_fetch: ['toolDescriptionWebFetch'],
  bash: ['toolDescriptionBash'],
  read_image: ['toolDescriptionReadImage'],
  terminal_open: ['toolDescriptionTerminalOpen'],
  terminal_send: ['toolDescriptionTerminalSend'],
  terminal_read: ['toolDescriptionTerminalRead'],
  terminal_signal: ['toolDescriptionTerminalSignal'],
  terminal_close: ['toolDescriptionTerminalClose'],
  terminal_list: ['toolDescriptionTerminalList'],
  create_worktree: ['toolDescriptionCreateWorktree'],
  session_search: ['toolDescriptionSessionSearch'],
  session_event_search: ['toolDescriptionSessionEventSearch'],
  session_trace: ['toolDescriptionSessionTrace'],
  session_event_trace: ['toolDescriptionSessionEventTrace'],
  session_event_read: ['toolDescriptionSessionEventRead'],
  ralph: ['toolDescriptionRalph'],
  compact_now: ['toolDescriptionCompactNow'],
  context_status: ['toolDescriptionContextStatus'],
  timer_agent: ['toolDescriptionTimerAgent'],
  todo_write: ['toolDescriptionTodoWrite', 'toolDescriptionTodoWriteParallel'],
}

/**
 * The description the tool area shows for `option`, in the language `t` currently reads.
 * @param option - the row's technical name and its original description.
 * @param t - the page's locale reader.
 * @returns the translated sentence when this build carries one for that exact declaration, the original text when it
 * does not (a later or unsampled declaration), or the existing no-description sentence for an empty original.
 */
export function toolDescription(
  option: Pick<AgentTeamToolCatalogOption, 'name' | 'description'>,
  t: TeamSidebarProps['t'],
): string {
  if (option.description === '') return t('toolNoDescription')
  // Own keys only: a plain object literal answers `constructor`, `toString` and the rest of its prototype for an
  // unsampled tool name, and a row is obligated to keep its original text rather than throw over its own name.
  if (!Object.hasOwn(keysByToolName, option.name)) return option.description
  const key = keysByToolName[option.name]?.find(candidate => en[candidate] === option.description)
  return key === undefined ? option.description : t(key)
}

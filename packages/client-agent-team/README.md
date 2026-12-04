# @contexera/dsh-agent-team/client

English | [中文](README.zh.md)

The optional Web Client for Agent Team. It adds Team mode through public Client slots and typed Host Remote methods; it does not own Team data or unread state.

## Human workflow

Team mode opens the Projects workspace by default. Human navigation follows Workspace → Project → Thread; a Task is an optional card/header overlay on a Thread, not a navigation level. A top-level Project Message defaults to a taskless Thread; the Human composer has a default-off **As task** control for atomic Task creation, and a taskless Thread can later be promoted by the Human through a durable Host mutation. Promotion rereads Host projections rather than synthesizing an optimistic Task. Taskless Threads retain reply, follow, mentions, Inbox, read, and history, while status, Claims, and Task-resolution controls appear only after a Task exists. The Client does not display, enter, or poll a Human Inbox. Opening a Thread performs a Host-owned `readThread` and shows the public Thread timeline, bounded history, any active Claims, and runtime risk for claimed Agents in an error state. Both faces of a Thread — the full Thread page and the discussion panel — carry one follow control whose pressed state is read from the Host's `threadObservations` follower set, and a follow or unfollow is written through the Human `changeAttention` Remote; the control never optimistically flips, so a refused write leaves the previous standing on screen with its failure beside the control. The Human follow/unfollow observations themselves are not rendered as history. Human messages render as literal text while Agent messages render through the shared Harness Markdown primitive; the timeline opens at the latest fact, follows new content only while the reader stays at the bottom, and keeps prepended history visually stable. Reading is fully automatic: a bounded read's remaining unread drains through continued Host reads (no manual read or continue-reading controls exist), and arrivals while the Thread is open are acknowledged durably regardless of scroll position — a reader away from the bottom sees only a pure “↓ N new update(s)” jump hint with no read semantics. Known branded Task refs in message bodies render in place as clickable `Task #N` links and resolve to their home Project and Thread, including inside Agent Markdown and across Projects; model-style doubled-colon or uppercase spellings are canonicalized before lookup, and a code span holding exactly one ref renders as its link too. Code blocks and code spans holding more than a ref stay literal; unknown refs remain non-navigable.

The sidebar rows carry their own controls: the ⋯ row menu opens per-row editors, `updateProject` renames a Project's name/description and `updateMember` edits an Agent's handle/description while that Member's model target goes through its own narrow `submitMemberModelTarget` (memberId, requestId, the model or `null`, and the expectedTargetVersion the dialog read; never a handle or description override). The editor therefore shows three separate facts — the target is saved, whether the echo landed on the current Session binding, and whether a real request has applied it — and never claims a save on a refusal or a version conflict, which reports the currently accepted target and version the Host answered with. A target change keeps the dialog open until the Host projection is read again (saving wakes nothing and issues no model call). The model picker reads the Host catalog through the session-independent `llm.models` RPC. Clicking an Agent card temporarily shows that Member's Session inside Team mode without discarding the selected Project or Thread underneath. Both row menus also carry a danger **Archive** entry: `archiveMember` and `archiveProject` hide the entity from every surface (durable data kept, active Claims released) behind a destructive-confirm dialog that states the no-restore-entry-point contract; archived rows disappear with the workspace-scope refresh, and mention candidates and member pickers exclude archived Members. There is no sidebar archive list or restore entry this round. Opening the Member editor from a Member row's menu puts initial focus on the name input, and Cancel or Escape returns focus to that row's visible menu button — see [the accessibility baseline](../../docs/frontend-design/refresh-copy-accessibility.md#accessibility-baseline).

The same dialog's Profile section states what this Workspace actually applied instead of summing its fields up: the
desired revision keeps its own row, the address's application record names its own revision under a label for its
state — actually applied, pending, or failed — and the one target sentence is read from that record alone. Applied at
the selected revision, it says the target version is applied here; failed, or pending with fields already reported,
it says the target is saved but not fully applied at this address, and a synthesis reading that saved nothing says
only that this address is not fully applied; a pending record with no reported field says nothing beyond unreported.
Every field line carries its own name, and the neighbouring capability and optional-tool records speak only for
themselves. The section also lists every Workspace this Member participates in, one row per address with that address's own application record and revision: a row whose read failed says unknown rather than becoming a pending or failed application, one address's failed read does not suppress the others, the partial sentence appears only when a row is known to miss the selected target, and nothing claims the Profile is applied at every address. See [the Client boundary](../../docs/architecture/client-and-remote.md#client-data-and-presentation-boundary).

The same Edit Agent dialog includes optional tools and explicit re-confirmation, using its original Save button. Each row's description and the directory keyword search follow the DSH interface language: a row shows this build's translation only where its technical name and complete original description both match an entry in the Team dictionary, keeps its own original text otherwise, and keeps the existing no-description sentence for an empty original; switching the language rereads nothing, submits nothing, and leaves the checked draft and the payload as they were. See [the component contract](../../docs/frontend-design/components.md#member-tool-editor) for the draft, feedback, and separate saved/effective/application states.

The Client uses these Host projections and mutations:

- `readThread` acknowledges a Thread batch.
- `threadHistory` pages older facts without marking them read.
- `promoteThread` atomically attaches a real Task to a taskless Thread and records its structured `promote` Task activity.
- `resolveTaskRefs` resolves known branded Task refs to their display number and home Project/Thread for navigation.
- `updateProject` commits a Project rename (name/description display facts).
- `addProjectOwner` / `removeProjectOwner` edit a Project's Agent owners from the Project edit dialog; the section renders only when the Host `view` reports rules version 2 or later, and the Human is always listed as a fixed owner.
- `postMainMessage` / `startThread` / `readMainStream` / `mainStreamHistory` drive the Project's Main stream; the Project page uses them only when the Host `view` reports rules version 2 or later (the first tab becomes the Main stream, and the composer's `讨论/任务` toggle starts discussions and Tasks).
- `archiveProject` hides a Project from every surface with its facts kept (no restore entry point yet).
- `updateMember` commits Agent handle/description edits and no longer carries a model (an absent field keeps the stored override).
- `memberModelTarget` reads a Member's accepted model target with its version, derived echo, and read-only application state; a Workspace-scope `changes` wake makes the Client read it again.
- `submitMemberModelTarget` submits that Member's persistent target narrowly (`null` clears the dedicated target back to Host-default inheritance). A business refusal rides the `rejected` result variant with its closed vocabulary; only a transport failure is a thrown branded error.
- `addMemberFromProfile` creates a Member whose initial configuration is one shared Profile revision the Human
  picked: the request carries identity, Workspace, Projects and the revision id, and no preset, model, or
  capabilities — the revision is the only configuration source. Only shared Profiles are offered (a Member's
  personal Profile is not a template), the manual model control is disabled rather than hidden, and an
  unavailable revision is a refusal that says no Member was created while the draft stays editable. Every
  single-choice field in the create and edit dialogs — source, shared Profile, revision, model, effort — is the
  same local control built on the public `Menu`, so the two dialogs share one trigger and one keyboard language
  (Enter/Space opens, arrows/Home/End move, Enter selects, Escape closes the list and returns focus).
- `memberToolOptions` reads one Member’s saved selection, current options, effective set, and application status without caching Host-local selection tokens.
- `submitMemberToolSelection` narrowly saves that Member’s optional-tool choices with a selection-version fence; an empty selection restores tool defaults. Authorization and durable outcomes are defined in [Host authority](../../docs/architecture/host-authority.md#member-capabilities-and-skills).
- `archiveMember` hides an Agent from every surface with its session log and private memory kept (no restore entry point yet).
- The Member editor's Profile section reads that Member's personal Profile on its own: `profile:${memberId}` and the revision its head names, never the shared template's history, so expanding a shared revision list cannot overwrite a personal draft. It states the personal revision, the source revision the Host recorded on that revision, the fields in that recorded difference with their values, and at most one sentence about the Head version. A personal submission reuses the existing `submitMemberProfile` with the captured personal head version and source, and an accepted answer installs the Host revision and re-reads the desired row and applied state — saving is not applying. A revision whose origin is legacy, or a difference that carries fields beyond persona, states why it cannot be edited here instead of dropping those changes.
The Host Remote also exposes `threadObservations` and `changeAttention`; both Thread faces render the follow control, and the observation history stays unrendered. `changes` is a scoped streaming Remote consumed through Harness `ctx.remote.$stream()`. Each page shares one logical subscription per scope and Harness multiplexes it over the page's shared WebSocket, so opening several Team pages does not reserve ordinary HTTP connections for notifications. Every opening/reconnection baseline triggers a Host reread, including unchanged versions; leaving the last subscriber cancels that scope. Opening a Thread performs parallel initial reads and may perform a baseline catch-up, but private read acknowledgments cause no shared notification loop. See [architecture](../../docs/architecture/host-authority.md) for the authoritative scope and recovery contract.

Team mode, selected Workspace, and the last selected Project or Thread are persisted in browser storage, so returning to Team restores the previous location. Attention, unread counts, revisions, observations, and Thread facts remain Host-owned. Durable mutations are refreshed from Host after commit or rejection.

## Composition boundary

The package contributes the Team workspace, conversation, and footer slots through the public Harness slot APIs. It also registers a Team-owned Chat node for a Member Session input that a Team preflight guard rejects before the ordinary transcript admits it; the input is reconstructed from that Session's inbox events and rendered through the existing Chat user-content factory. This integration consumes the public `@deepseek-ai/dsh-client-ui-chat` slot and type contract, declared as a Client peer. It does not modify Harness source, replace shipped stores, or read the operation ledger. The `team-member` preset remains the only place where model-facing Team tools and guidance are enabled.

## Development

Run package checks from the repository root:

```sh
npm run typecheck
npm test
npm run build
npm run test:browser
npm run preview:ui
```

`test:browser` runs the deterministic, credential-free assembled Team journey. `preview:ui` loads isolated Host fixture state with model streaming disabled. Use the root `npm run preview` only for credentialed live Agent interaction.

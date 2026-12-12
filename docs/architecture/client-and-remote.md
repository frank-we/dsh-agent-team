# Typed Remote and Client boundaries

English | [中文](client-and-remote.zh.md)

## Typed Remote
`@Remote` annotations on the Team service are inputs to `scripts/generate-typert.mjs`, which uses Harness `WorkspaceAnalyzer` and `FaceModelEmitter` to emit Host and Client artifacts under `packages/agent-team/lib/`.

```text
Host face declaration → generate:typert → Typert Host + Remote client → ctx.remote.$mount(...) → Client remote service
```

`InvocationDescriptor` is local reflection metadata, not a wire message. Wire fields remain explicit typed values. Update declarations/tests, regenerate, and run typecheck/build; never hand-edit artifacts.

Read requests state their purpose instead of sharing one projection shape. `view` takes `includeCatalog` only when the caller wants the Task/Thread/Claim catalog of the whole request scope — the address book the model-facing `team_view` renders; the Client's reads never ask for it and render the page they requested.

## Remote failure vocabulary
Generated Remote methods resolve a `RemoteResult`: `{ ok: true, value }` carries the business result, `{ ok: false, error }` carries a failure whose stable `code` discriminates and whose `details` the code narrows without a cast.

- Business rejections — `unread_required`, `stale_revision` — stay result unions: they are the normal control flow the Client already models, not Remote errors. They are also the whole rejection vocabulary of a version-2 write: a mention or an answer delivers directly, so no write asks the caller to send it again.
- The model-target submission follows the same split with a closed vocabulary of its own: `submitMemberModelTarget` answers every business refusal (`unauthorized`, `binding-unresolved`, `host-not-ready`, `member-not-enabled`, `invalid-request`) inside its `rejected` result variant, and a thrown branded error means a transport-level failure only — the Client renders rejection copy from the code, never from a message.
- `submitMemberToolSelection` returns `accepted`, `unchanged`, `conflict`, or `rejected`. The rejection reasons are `unauthorized`, `host-not-ready`, `member-unavailable`, `invalid-request`, `selection-expired`, `tool-unavailable`, and `tool-conflict`; transport failures remain separate. The Client maps the reason to localized copy, never parses diagnostics.
- An expected cross-Remote failure that needs its own Client branch is thrown as a `RemoteError`; the owner declares its code by merging it into `RemoteErrorDetailsMap`, and Team merges its codes into the public types entry both faces compile against. Team's first code is `team/attachment-not-found`: the attachment read separates a gone cache entry from every other failure.
- The Latest Threads queries carry three codes of their own: `team/latest-snapshot-invalid` (a foreign, stale, or corrupted snapshot or cursor), `team/latest-access-denied` (the caller no longer holds access), and `team/latest-project-unavailable` (the Project is archived or no longer readable). Each names only the Project it was asked about, and the Client answers each with its own reload state instead of falling back to the Main stream.
- Clients branch on `code`, never on message text — the message is a human diagnostic, not contract. Unknown codes and unclassified Host exceptions arrive as `gateway/internal`, so each branch keeps a generic fallback: the attachment preview settles a not-found into the expired chip, caches no other failure, and lets a later render retry the Host.

## Client plugin and slot composition
The external Client plugin leaves the shipped Shell as outer-layout owner. Team adds one global panel and shadows three seats:

```text
sidebar.panellist           additive Team row, order 20
main (key agent-team)       Team panel, priority -100
sidebar.workspaces          Team shadow, priority -100
main (key conversation)     Team shadow, priority -100
sidebar.settings            Team shadow, priority -100
```

Activation mounts `agentTeamRemote`, waits for `remote.agentTeam`, then registers the Team panel, its rail row, and the mode shadows. `dsh.client.inject` describes the module graph but does not guarantee apply order or service readiness; use `ctx.slots.inject()` when a declaration may appear later.

The panel row and Team mode are one fact: the row is the shell's own rail button, selecting it enters the mode, and another panel taking the column leaves it. A null selection is left alone — an embedded Member Session view clears the panel to own the column and the mode has to survive that — while the mode's own foot row clears the panel itself. A restored mode re-selects its panel unless a panel was already selected at mount, in which case that panel keeps the column and the mode stands down.

A slot parent's `children` declaration is both render site and authority. Team's `sidebar.workspaces` shadow must not redeclare shipped `sidebar.workspaces.directoryFlow`; Harness SlotCore rejects duplicate live declarations. Do not copy private WorkspaceBrowser, ConversationRoot, Shell, or private CSS. Use public Harness services and exports, such as `ctx.workspaces.pickDirectory()`, and record limitations rather than depending silently on private implementation.

## Client data and presentation boundary
Client components do not reach into `ctx`, the operation ledger, or Host classes. Data and callbacks arrive through slot owner props, runtime props, declared stores, or injected faces. Presentation consumes Host projections and local navigation state and does not invent durable facts.

New Project composition defaults to taskless and exposes default-off 「作为任务」 for atomic Task creation. Taskless Threads retain reply/read/follow/Inbox behavior but gate status, Claims, and resolution controls until promotion. Promotion is non-optimistic and followed by rereading Thread and supplemental projections.

The Human Client consumes the Host's Inbox projection, never keeps a parallel Inbox authority, and acknowledges nothing by opening the page. That projection is the 「收件箱 / Inbox」 queue: a merged per-Workspace badge and page covering each reader's whole unread slice, where mentions are counted inside it, never its admission rule.

It also carries a second 「最近活跃」 slice that an Agent's Inbox never does — the Threads that reader has written a Message in, so a Thread they replied to is theirs whether or not they follow it. That slice is newest activity first, each Workspace's own slice bounded to ten while the merged page shows at most five.

Team navigation mode, Workspace selection, the last Project/Thread, and the Inbox page position are browser-persisted; unread and Attention are Host-owned.

The Latest Threads tab consumes the two read queries (`projectLatestThreads`, `projectLatestThreadsState`) through the generated Remote contract and keeps only presentation state: one query generation per snapshot, a request epoch per page and state check, and no durable copy of rows, tokens, or ordering anywhere. Tokens and cursors are echoed back exactly as issued — never parsed, never persisted, never carried into a reply or claim.

A successful refresh swaps the whole snapshot and returns to the first page; late responses from a superseded generation are dropped rather than merged, a general Project invalidation only triggers a state re-check (the hint count and card metadata move, the list and its scroll do not), and content the Host reports as no longer visible is removed on the Host's word alone.

The Member tool editor calls `memberToolOptions` and `submitMemberToolSelection` directly through generated Remote, outside the query cache: tokens belong to this Host instance. Workspace changes trigger rereads; tokens and re-confirmation stay in the dialog draft, never browser storage. See [Host authority](host-authority.md#member-capabilities-and-skills) for authorization and [the component](../frontend-design/components.md#member-tool-editor) for interaction.

The private-memory tree is one generated-Remote read (`memberMemory`) with presentation state only: the collapsed/expanded flag and the last snapshot. It never joins the query cache, keeps no shadow copy of rows, and never assembles a filesystem path — the client holds neither `privateMemoryPath` nor any portion of the Host home (both greps stay at zero), because the Host answers paths relative to the Member root.

The Agent creation dialog has two sources for the initial configuration, and the choice is the form's own state:
the manual form keeps its request, its model route pre-check and its retry identity, while choosing a shared
Profile revision submits `addMemberFromProfile` with identity, Projects and the revision id alone.

That single source is why the manual model control is disabled — not hidden — in the second mode, and why the
list holds shared Profiles only: another Member's personal Profile is configuration, not a template. A revision
the Host cannot use comes back as a business refusal, so the dialog says no Member was created, keeps the draft,
and waits for the roster rather than drawing a row from the answer.

Every single-choice field in those dialogs — the creation source, the shared Profile, the revision, and the editor's
model and effort — is one local presentation component composed from the public `Menu`: the trigger carries the
existing select styling and the portaled list is the shared card, so a menu opens, moves and returns focus the same
way wherever it appears.

That component owns its open/closed state and nothing else: the Profile reads, the request and the durable facts stay
where they were.

A roster read that names a Workspace carries each Member's `execution` for that address; a global catalog read omits it and keeps the origin aggregate.

The Client composes the two once, in one view helper shared by the Agent row and the reference chip. The Member's own lifecycle state decides identity and global actions; the address's projection decides the dot, the failure line and whether its Session may be opened. Any surface drawing a Member for a named Workspace — the mention menu's online-first order included — reads that view, not the aggregate; a catalog surface has no address, so it keeps the aggregate.

A projection naming another Workspace is no answer for this one, never a reason to fall back to the aggregate. Opening and recovering send the Workspace being drawn, and a rollover is followed only once the seat's own address reports itself active.

The Member editor's Profile section and the Profile settings page share one presentation module for the address's
applied state, and it states separate facts rather than a summed-up claim: the desired revision, the revision this
address's own application record names, one line per reported field with its own name, and at most one sentence about
the target.

That sentence reads the record — applied at the selected revision says the target version is applied here; failed, or
pending with fields already reported, says the target is saved but not fully applied at this address, while a
synthesis reading that saved nothing gets neutral wording instead; a pending record with no reported field is
unreported rather than failed.

No sum of field states stands in for the record's revision, and a record at an older revision names that older
revision. Neighbouring records keep their own scope: the row chip states that this address's capability record is
updated or pending, and the optional-tool line names the saved selection, so neither reads as the whole Profile
taking effect.

The Member editor also reads the Member's participating Workspaces and states one row per address, each with its own
application record and revision: a row whose read failed is that row's own failure rather than a pending or failed
application, one address's failed read does not suppress the others, the partial sentence is stated only when a row is
known to miss the selected target, and no sentence here claims the Profile is applied at every address.

The same editor reads one Member's personal Profile as its own short-lived read: the profile id is
`profile:${memberId}`, the revision is the one its head names, and an answer naming another profile, another Member
or a revision the head does not point at is that read's failure rather than a row borrowed from elsewhere.

A personal submission carries the captured personal head version and the source revision the Host recorded on that
revision. An accepted answer installs the Host revision and re-reads the desired row and this address's applied state,
so the editor never presents a save as an application. A revision whose origin is legacy, or whose recorded difference
reaches beyond persona, is stated as not editable here instead of being saved with those fields dropped.

The Team sidebar keeps Projects/Agents ordering as a browser-only `localStorage` preference, merged over Remote defaults.

An embedded Member Session uses the shipped composer unmodified: the Team registers no member-session composer surface — no seat shadow, no trigger sources, no dock strip. rc.1 moved the trigger-menu overlay into `conversation.composer.bar`'s children, where a shadowing entry would inherit — and strand — the overlay. The Team's own command/member reference entry points carried no irreplaceable value over the shipped vocabulary, so they were removed together.

Ordinary and member sessions share the same composer and vocabulary. Reuse public primitives and `--dsw-*` tokens, keep CSS in CSS Modules, and preserve Team mode restoration and narrow layouts.

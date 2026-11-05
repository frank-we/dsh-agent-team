# Ledger storage, notifications, and delivery

English | [中文](storage-and-delivery.zh.md)

## Team ledger storage routing
The Team Host owns a private SQLite backend and `DomainFacility` for `agent_team`, using `$DSH_HOME/storages/agent_team.sqlite`; other domains retain the Host's JSON default. This is deliberately not a `storage-domain` route override: changing that global row while toggling the bundle rebuilds unrelated storage consumers and can restart the Session controller twice, producing a duplicate file-upload resolver registration.

The backend is a vendored fork under our own package name (`@contexera/dsh-agent-team/sqlite-backend`, MIT, source `dsh-storage-sqlite` 0.1.5-rc.2, see `packages/agent-team/src/vendor/storage-sqlite/`): DSH Desktop generation installers strip `@deepseek-ai/*` copies and no shipped host closure provides the upstream package, so a loader row naming it blocks boot (GitHub issue #28). The fork keeps the upstream `sqlite` backend name and config shape, so existing media open without migration; the upstream package stays a devDependency only as the byte-compatibility fixture.

Three checks pin this: `packages/agent-team/tests/storage-sqlite-compat.spec.ts` proves both read directions under the real ledger descriptor, `packages/agent-team/tests/shipping.spec.ts` pins every reachable runtime root inside the host closure, and `node scripts/verify-desktop-strip-boot.mjs` replays a real Loader boot against a stripped generation. Diff the fork against the upstream file on every DSH compat round. Routing creates a new empty SQLite medium; an old `agent_team.json` is not read or migrated. `preview` and `preview:ui` use a minimal JSON overlay.

The storage benchmark measures only backend writes, not ledger validation, over deterministic operation documents near the observed 3.4 KB average:

```sh
DSH_BENCH_STORAGE=1 npx vitest run packages/agent-team/tests/storage-bench.spec.ts
```

JSON's whole-file rewrite cost grows with history — about 2.7× from 1k to 10k operations — while SQLite stays near the per-statement fsync floor. The startup path remains full `loadAll()` plus full replay, and the checkpoint/log direction is in [the storage architecture archive](../../.scratch/archive/2026-08/agent-team-storage-architecture/).

## Multi-page notification regression
`npm run test:browser` includes four pages in the same BrowserContext (not four isolated connection pools), then a separate BrowserContext. It checks rendered Projects, cross-page messages, closing a page, leaving Team mode, and browser-originated member queries under a 3-second regression threshold. This is a small-fixture regression bound, not a production latency guarantee. The complete journey also checks recovery without a new commit after intentional network loss. Screenshots remain under `artifacts/browser/`, including desktop and 390×844 multi-page views.

For a focused run: `npm run test:browser -- -t "four same-origin"`. Run the complete suite before accepting a transport change. These checks do not certify cross-page drafts, navigation storage, private unread synchronization, or hidden-page automatic reading; assess those separately.

## Notification durability regression
`packages/agent-team/tests/public-durability-n02.spec.ts` drives the real public composition — Loader, AgentLoop, Session, Team preset, a deterministic adapter, the SQLite WAL ledger, and the JSONL writer — through a process-fault matrix (delivered vs claimed-rejected vs admitted notice, a real-writer flush, the real request checkpoint, a parent `SIGKILL`, then a fresh cold read of both original mediums), never a mock.

It pins that a queued notice is durable yet unadmitted, that a pre-step rejection dequeues it without a `user/message`, that the save barrier is a real-writer `ctx.sessions.flush` whose `false`/rejection are untrusted, and that the request checkpoint withholds the adapter until the flush completes. The behavior these checks exercise is documented in [Memory, context pressure, and notifications](../team-collaboration/memory-and-context.md#agent-notification-boundary).

The unsaved-tail window (M05) is proven with a public test seam: a test-owned `SessionPersistence` adapter mounts as the only persistence service over a real JSONL backend hosted in an independent `Context`, so the backend's private batching router never sees main live events.

A committed prefix is flushed; a real Team Message then runs to completion only in the live Session (notice, `user/message`, adapter input, `turn/end`), and a real `SIGKILL` leaves the ledger anchor durable while the Session source for it is gone — a durable ledger anchor does not imply a durable Session source.

This proves only the controlled public adapter's fault window; it does not claim the shipped JSONL 200 ms batch timer is configurable off, nor that disk power loss or physical tearing is covered.

The partial-write case (M06) durably accepts a contiguous sub-batch before a `SIGKILL`, so recovery reads exactly that partial logical prefix and never a fabricated tail; the same-flush contract rejects with the first-registered failure's original value (including a non-`Error` value) only after every listener settles. A sibling listener's failure does not undo the real writer's full durable write — a fresh recovery after a real `SIGKILL` reads the full data from both original stores.

## Notification admission regression
`packages/agent-team/tests/public-admission-n03.spec.ts` drives the same real public composition through the maintenance/cancel admission matrix (P01–P07). It reuses N01/N02's runner-neutral boot and a test-owned ordinary candidate held by a revocable controller, so the candidate is never enqueued while a wait is pending and no Team marker or notice source is fabricated. Every assertion reads only the public Agent Interface (`runMaintenance`, `cancel`, `inbox`, `send`/`followup`/`steer`/`inject`, `whenIdle`, `status`), the `agent/*` events, and the durable `turn/end` log.

It pins that a released maintenance arms no turn and delivers the held candidate only after re-verification (P01); that user work during the hold or between settle and delivery wins, and an ordinary candidate never inserts its own turn (P02).

It also pins that `cancel(cause, { keepInbox: true })` aborts the active turn while preserving queued user input and the candidate, and the notifier removes only its own pending by id (P03); and that a default `cancel` clears the pending probe while the carried user — already a Session `user/message` — survives in the original Session, a later continuation resumes it ahead of the probe, and clearing the queue is neither admission nor read (P04).

It distinguishes real `completed` from `error`, `blocked`, `aborted`, and `max-tokens`, releasing the candidate only on `completed` (P05); and shows a timely next-step delivery does not abort an in-flight request, which completes normally (P06 request).

The same timely journey holds inside a real tool — a cooperative `exec.signal` tool on a plain public AgentLoop agent, since the team-member preset surfaces only non-blocking Team tools: the tool signal is not aborted, the tool finishes, and the probe reaches the next pre-step; a `keepInbox` cancel during the tool hold aborts the tool but preserves carried order (P06 tool). Waiters stay independent and disposing the composition releases an unsettled maintenance wait, so a stale release after unload delivers nothing (P07).

These checks prove only what the PUBLIC Agent Interface can express. They do not implement ordinary suppression inside the system; P05 shows the `turn/end` taxonomy is publicly observable for a gating policy, not that the loop suppresses a candidate. Only admitted carried input survives. The tool journey runs on a plain AgentLoop agent, exercising the same public driver Interface's tool capability — not a verified production timely lane or Member-preset behavior.

A default `cancel` does not automatically recover a not-yet-admitted pending user input, so its preservation is not claimed. The original Inbox insertion remains as Session `agent/inbox/spliced` history, and `clear` only empties the current inbox projection — an empty projection does not prove the history body or a durable source never existed. The notifier must not replay a cancelled pending input on its own authority from that old insertion, and durable trust in what was delivered rests on N02's actual flush and prefix evidence.

## Notification lifecycle regression
`packages/agent-team/tests/public-lifecycle-n04.spec.ts` drives the same real public composition — SQLite WAL ledger plus JSONL Sessions — through the lifecycle matrix L01–L06. L07 is QA's and the reviewer's independent re-check of N01–N04 on the same final version, not an executor test here. A real unload is a fiber-only dispose that keeps the medium on disk; the reload reopens the same durable root and Team startup re-activates the enabled Member via `agents.resume` into a new exact Agent and Session for the same durable id.

L01 shows the exact objects are replaced (same id, new identity), the preset is re-established, the resumed Session keeps the old generation's real work, the new instance completes its own work, and a stale old reference cannot reach the new adapter or Session.

L02 shows three late windows — an observed-but-unprocessed completed `turn/end` callback, an armed context-owned timer, and a barrier-held async re-verification — all go inert after a real reload while the new generation works. L03 shows a real unload aborts an unsettled maintenance wait, releases a cancel-requested but still-unsettled lifecycle wait, and settles an admitted in-flight model request through the adapter's abort contract; an old gate released afterwards delivers nothing.

L04 unloads only the Team composition, leaving the base AgentLoop, Session store, and preset registry live; the same ordinary non-Team Session does a real request and a real tool turn both before and after the unload — its actual request carries the installed tool and the user body with no Team tool name, and no Team preset is composed in either phase.

L05 reads the original ledger and full JSONL prefix through the public reader (empty checkpoint, base sequence zero, shipped inbox projection) using the real target notice identity. A queued notice is pending there before unload; after a clean unload the projection drops it and the original pending is gone, yet resume re-derives a NEW notice (new id bound to the same ledger fact) from the still-unread ledger.

That recovery is appended after the pre-unload prefix: the old insertion stays history and is not re-inserted, which is recovery of unread Team evidence, not a replay of the old insertion.

A notice the old process actually admitted is recognised as a `user/message` (same id, not re-listed pending) and carried forward on resume.

L06 corrupts one Member's Session artifact; boot survives and that Member is not activated. Its activation diagnostic is current Host runtime state re-derived from the failure, not a persisted ledger operation; the same Member's real Team unread fact stays unread in the original ledger, where the unread set the ledger re-derives is identical before and after the fault.

The other Member keeps working with its durable Session intact; one Member holding an unsettled lifecycle wait does not block another Member from finishing real work, and that wait is released as cancelled, not fulfilled.

These checks prove only what the public lifecycle Interface can express. L02's timer and re-verification are controllable probes standing in for a future scheduler, not production scheduling; a durable pending that survives a hard crash is N02's save-barrier evidence, reused rather than re-proven. This example exercises a clean unload only, not default `cancel`: re-deriving a new notice from still-unread ledger evidence is expected recovery of unread Team evidence, not a replay of cancelled user input, and production covered/read suppression stays out of this gate (N09).

## Control receipt regression
`packages/agent-team/tests/control-receipts.spec.ts` pins the durable half of the control-receipt contract and `packages/agent-team/tests/control-receipt-lifecycle.spec.ts` the lifecycle matrix; `packages/tool-agent-team/tests/team-tools-render.spec.ts` pins how the isolated listing renders. A control receipt records that one Member was the legitimate subject of a control fact when that fact's operation committed. It rides inside the same operation as the business change, in that operation's own `inbox` delta, so a receipt can never trail the change it describes.

Recipients are event-time only. The derivation reads the operation's own committed fields and the projection as it stood immediately before that operation — never the current active Claims, the latest accountable, a fact's `direct` flag, Attention, or message text.

A transfer names the new accountable and then the previous one, and the previous one receives its receipt even when it is also the actor. A close, an acceptance or a reopen names the event-time accountable plus the owners of the Claims that operation released or completed.

A departure — a Project archived, a Workspace left, a Member archived or removed — names the released-Claim owners and the Members whose open Tasks returned to the Human. An ownership change names the one Member whose own owner standing moved, plus each handover it caused. The Human never receives a receipt: its Activity and Inbox contract is unchanged.

A receipt is identified by the Activity it belongs to, or by its operation when the subject has no Activity of its own, so overlapping roles inside one operation merge into a single receipt while two distinct facts never do.

The original read path consumes them. A `team_thread` read — of a Thread or of the Main stream — clears exactly the receipts whose fact identities it fully presented, so a read that stops short of a fact confirms nothing, another Member's read acknowledges nobody else, and a retried request id writes nothing new. `controlCount` counts the Member's own unread receipts. `totalUnreadCount` is the union of ordinary unread and receipt facts, counting an Activity marker or ordinary follow only once. The ordinary page counts only receipts whose source is still reachable.

Discovery is a separate bounded listing, `team_inbox` with `scope: controls`. It holds every receipt the caller owns — including sources it can no longer open — with its own limit (1–100, default 50), its own whole-set count, `hasMore`, a sequence-plus-identity continuation, and a per-row `reachable` derived from today's access rather than stored. `controlSourceWorkspace` matches only the caller's own sources, by exact id or a unique prefix of at least six hex characters; an unknown or ambiguous argument is refused rather than answered as an empty page.

Strict replay re-derives the whole receipt set from the pre-operation projection and compares it exactly, so a dropped, forged, re-addressed, cross-source, duplicated or extra-field receipt is refused on reopen — as is a receipt smuggled into an operation written before the rules existed. Rules version 3 is adopted inside `initialize`'s own queued task, ahead of every business operation including startup recovery; an older segment keeps its stored bytes, is never back-filled, and replays under the version that wrote it.

These checks prove only what the public ledger and tools can express. A receipt whose subject has no Activity of its own is counted, and no ordinary read can confirm it: losing access keeps the ordinary read's safe refusal, and the confirmation path itself is [Narrow control read](#narrow-control-read). A suspension writes no receipt, because it releases nothing. No notification, delivery-timing or timer behaviour is claimed here.

## Narrow control read
`packages/agent-team/tests/control-narrow-read.spec.ts` closes the path a control receipt leaves open: a receipt whose source the reader can no longer open has no ordinary read to confirm it, and `team_thread` read answers that case by carrying `activityRef` or `operationId` instead of a Thread or Main stream address. `activityRef` names one event; `operationId` names the reader's whole atomic group from one operation, in that operation's own order, so the group is confirmed whole or not at all.

`packages/tool-agent-team/tests/team-tools-render.spec.ts` and `reading-budget.spec.ts` pin the render shape and the shared budget: the budget is 32 * 1024 characters, a result at the budget minus 64 is accepted, one character more is refused, and a group is never split to fit.

Authentication is the exact live Agent → enabled Member pair and precedes any source ref, so the narrow read resolves no Workspace participation at all: the source it addresses is exactly the one the reader may have lost. An unknown ref, another Member's receipt and a source the reader holds no receipt in are one denial, and a swapped identity reads exactly the same.

The answer carries the reader's own minimal events, the source address and today's access statement — no source discussion, no attachment, no other Member's history, no internal path, no write token, no restored authority.

Capacity is decided before the ledger writes anything: the render is measured inside the ledger queue against the model's reading capacity and the fixed 32,768 UTF-16 output budget, so a group that does not fit consumes nothing and stays unread, and a refused preview leaves the ordinary read's own permission refusal untouched. The fixture drives discovery, read, confirmation, and then an ordinary read and a write that are still refused; restart parity keeps the same answers after the ledger is reopened.

These checks prove only what the public ledger and tools can express. A narrow read confirms a record and never restores a permission: a source that is gone stays gone for every other purpose, and a receipt whose subject has no Activity of its own is confirmable here and by nothing else. No source discussion is widened into view, and the access statement is derived when asked rather than stored, so a later change in access reaches this read and the listing row alike.

## Delivery checklist
- No shipped DSH defaults were changed accidentally.
- Package README, manifest, exports, and visible behavior agree.
- Remote changes were regenerated; no artifacts were hand-edited.
- Client changes have real composition or browser evidence, not only component tests.
- Reports contain only checks that actually ran.
- `git diff --check <base>..HEAD` passes on the delivered range.
- Live preview, UI preview, and browser replay do not switch modes implicitly.
- No API keys, profile credentials, temporary overlays/tests, or browser artifacts are committed.

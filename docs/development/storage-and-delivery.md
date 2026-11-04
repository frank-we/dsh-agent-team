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

## Delivery checklist
- No shipped DSH defaults were changed accidentally.
- Package README, manifest, exports, and visible behavior agree.
- Remote changes were regenerated; no artifacts were hand-edited.
- Client changes have real composition or browser evidence, not only component tests.
- Reports contain only checks that actually ran.
- `git diff --check <base>..HEAD` passes on the delivered range.
- Live preview, UI preview, and browser replay do not switch modes implicitly.
- No API keys, profile credentials, temporary overlays/tests, or browser artifacts are committed.

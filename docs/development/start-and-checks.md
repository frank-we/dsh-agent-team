# Start and checks

English | [中文](start-and-checks.zh.md)

## Scope
This document records maintenance workflows for the repository. Exact command definitions remain authoritative in the root `package.json`, package manifests, and `scripts/`; update configuration first when a command changes, then update this document.

## Start developing
This repository is an independent external DSH bundle. End users install the published package; local development and real Web verification require the adjacent `../deepseek-harness` checkout.

```text
../
├── deepseek-harness/
└── dsh-agent-team/
```

Install dependencies with the command specified by the root README:

```sh
corepack pnpm install
```

`pnpm-workspace.yaml` does not declare `packages/*` as workspace members: the repository publishes one root npm package and its three `packages/*` directories are build targets of that one workspace, not independently installable packages. The file is still load-bearing — it disables automatic peer installation and carries the build-approval and release-age settings this repository relies on — so do not change or remove it because a directory lacks its own manifest. The root `node_modules` and adjacent Harness checkout provide the packages and source mappings needed for local development.

## Verification gradient
Run the smallest sufficient checks for the change:

```sh
npm run generate:typert
npm run typecheck
npm run check:docs
npm run check:core-skills
npm run check:boundaries
npm run check:memory-steps
npm run check:versions
npm run check:session-reads
npm run check:facades
npm test
npm run build
npm run lint
npm run duplication
npm pack --dry-run
npm run check:artifact
npm run check:public-baseline
git diff --check HEAD
```

Their responsibilities are:

- `generate:typert` emits Typert Host/Remote artifacts from the Host face in `packages/agent-team/src/`.
- `typecheck` regenerates Typert and checks Host, tools, Client, and the Node scripts listed in `tsconfig.scripts.json`, including Session trace and Team performance entry points. A failing `generate:typert` step aborts under its own message — a `TypertAnalysisError: typert(host): …` line embedding the real `TS…` code — so scanning the output for `error TS` alone can read green on a real failure. The exit code decides; a grep only finds a failure you already know is there.
- `check:docs` mechanically enforces the rules in [`AGENTS.md`](../AGENTS.md): bilingual pairing with a working switcher, a shared heading outline per pair (the same headings at the same levels), relative links, `#fragment` heading anchors, the per-file longest-block ceiling recorded in the script, and both indexes naming exactly the documents that exist. It covers the four README pairs as well — the repository root and one per package — plus the root contributing pair, each set with its own switcher wording. Run it on its own for a documentation-only change.
  - `node scripts/check-docs.mjs --budgets` prints the per-file longest-block table instead of deciding.
- `check:core-skills` mechanically enforces the shipped skill contract under `packages/agent-team/core-skills/`: the front matter names the skill after its directory and its description names real triggers, the whole skill stays inside the reviewed budget in `scripts/check-core-skills.mjs`, every relative link stays inside the skill directory (an installer copies that directory alone), and every file under `references/` is linked from `SKILL.md`.
- `check:boundaries` mechanically enforces the package seams described below: no file under `packages/*/src/` may reach another package by a relative specifier that escapes its own package directory. `import type` is exempt because it is erased before runtime, and test files are out of scope because they deliberately wire directories together. Declared subpaths such as `@contexera/dsh-agent-team/remote` are the supported way to cross a seam.
- `check:memory-steps` mechanically enforces one local rule over the memory files module: every owner-sensitive FileSystem call and every `mkdir`/`rm` starts inside the one `#step` thunk, which reads permission synchronously before the effect and again after it recovered. It reads the syntax tree rather than the text, so a comment quoting an unsafe call stays legal while an unawaited call is still caught; its exceptions are named per method. This constrains that module, not the whole repository or the OS.
- `check:versions` mechanically enforces the certified-version consistency rule: the CI tag, the setup tag, the development guide, the READMEs, the architecture doc, the compatibility baseline, and the bug-report placeholder must all state the same DSH baseline (in both languages). That baseline must also be the lower bound of every `@deepseek-ai/dsh-*` peer range. It asserts mutual agreement, never a hardcoded version, so it passes unchanged on every release lane. Run it on its own after touching any version string.
- `check:comments` mechanically enforces two comment rules over `packages/*/src` and `scripts/`, excluding `vendor/`. First, a per-scope comment-line budget recorded in the script (see its header). Second, a comment may not cite `.scratch/`, a work-item number, or an acceptance criterion: none of those resolve for a reader of the published package, and work history is not an authority. A bare `issue #<n>` is fine — it resolves to a real GitHub issue — and so is `Task #<n>`, a documented Team entity.
- `check:facades` writes nothing: it recomputes the path facades from the adjacent Harness checkout and refuses a committed `tsconfig*.json` or `.generated-harness` marker that differs from the generated output, so a subpath added to `scripts/sync-paths.mjs` cannot land without its regenerated facades. `npm test` runs it, which is why a fresh clone regenerates the facades first (see [`environments-and-install.md`](./environments-and-install.md)).
- `test` regenerates Typert, runs `check:facades`, `check:docs`, `check:core-skills`, `check:boundaries`, `check:memory-steps`, `check:versions`, `check:comments`, `check:execution-identity`, and `check:session-reads`, then runs Vitest.
- `check:execution-identity` reads `requireCurrentExecution` by content anchor and fails when a code line inside it compares `executionHandleFor`/`executionHandleAt` with the entry's own handle — an origin-only refusal or a tautology, both already landed here. Comment lines print as information. `scripts/isolate-dsh-home.setup.ts` gives each test file an isolated `DSH_HOME`; tests needing a particular home must save and restore it. Startup does not prune ledger-unknown Member directories; explicit Member removal removes that Member's private memory.
- `check:session-reads` refuses reads of the deleted `member.sessionId` field in four pattern families: dot access (plain, `?.`, `!.`), bracketed `['sessionId']` on `member`, the `['member']['sessionId']` pair, and `in` — quotes may be single or double throughout. Static pattern scan, not type-aware. Client pages read the Member via `rosterAddressKey(`; per-file counts and line numbers must match. Reach: three `src` roots + `scripts/`; skips `vendor/` (a vendored fork, like `check:comments`) and itself by exact path. 31 `.mjs` under `scripts/` sit outside `tsc`; `npm test` never runs it.
- `test:window` takes the full-suite window lock and writes the record line. A full-suite reading that will be cited must come from it: a bare `vitest run` reading carries no window, so it cannot say which tree it measured or whether anything else was running.
- A stale compiled tree is its own failure. `test` refreshes the Typert artifacts only; the compiled trees under each package's `lib/` — the schema and implementation a cold-read or preset-row spec reaches through the declared subpaths — are rebuilt by `build` alone.
- Run `npm run build` before trusting a cold-read or preset-row spec — after a change that alters a stored record shape, and on any fresh worktree, where `packages/*/lib/` does not exist at all.
- A spec's own source is compiled in the Vitest process and reads no `lib/`; the preset row it boots does — bare package names in the row resolve through node_modules to each package entry, which is the compiled `lib/`.
- Skipping that build is an environment red to rebuild away, not a product defect: a storage-shaped `DomainError` for a cold read, and `RemoteError` `member-context … never started` for a spec that boots a preset. Every such cell fails in setup within seconds — the missing tree, not the behaviour.
- A restore-path case can pass a single-file run and fail the full parallel run. That divergence names the test window before it names the product: rerun the file alone first, and only read the red as a product defect when it stands in both.
- The suite pins one time zone (`Asia/Shanghai`, in `vitest.config.ts`), because time rendering is zone-dependent by contract: a seat states the reader's own clock, so the same expectation otherwise reads as a different hour on every runner — UTC in CI, UTC+8 where this is maintained. The pinned zone is deliberately not UTC, which keeps the assertion sharp: a formatter that reaches for `getUTCHours` renders an hour that is not the reader's and fails here. A date-sensitive test may therefore assert a literal clock time rather than read the runner's zone for its expectation.
- The Client bench (`packages/client-agent-team/tests/harness.tsx`) fails a spec whose rendered shipped slot entry crashed: the shipped error boundary contains the throw and reports it only through `console.error`, so an unguarded run stays green while the surface is gone. That bench also supplies what jsdom lacks (`ResizeObserver`, `document.fonts`) and the whole `conversation` service face — an absent observable member is not a missing method but a `WeakMap.set(undefined)` throw in the renderer's hook cache.
- `build` uses the restricted Node cleaner to clear package `lib/` directories, regenerates Typert, builds all three source trees, and uses Harness `tsdown` for the Client bundle. The published artifact remains one root npm package.
- `lint` runs oxlint.
- `duplication` runs jscpd over `packages` and `scripts` using `.jscpd.json`; treat its output as a place to look, never as a verdict, because it reports moved and restructured code as readily as copied code.
- `pack --dry-run` checks the root bundle's published contents; `prepack` runs the full build first, so it is a release prerequisite rather than an everyday check.
- `check:artifact` reads back what `npm pack` would actually ship and refuses an artifact that would ship broken: stray `.ts`/`.tsx` sources, a missing `cordis.patch.yml`, or a runtime relative import whose target is not inside the tarball. That last one is invisible to every local check, because the working tree has every file. Run it after `build` and before publishing.
- `check:public-baseline` compares the certified DSH baseline declared by the `@deepseek-ai/dsh-*` peers against every public surface that restates it by hand — both READMEs and the pinned compatibility discussion in the Harness repository. A surface it cannot parse is a failure, never a skip, so rewording a README cannot quietly drop it out of coverage. It needs `gh`; `--offline` skips the discussion read and is for local iteration only.

Both gates are publish-time checks rather than everyday ones; [`release-runbook.md`](../release-runbook.md) places them in the order a release runs them.

Changes affecting browser bundles, Client modules, slots, Remote activation, bundle manifests, or visible UI must also run:

```sh
npm run test:browser
```

Visible UI changes touching Team controls or surfaces additionally run the mechanical design-language audit (shipped-reference tripwires included):

```sh
node scripts/audit-ui-parity.mjs
```

The audit compares Team Client CSS/TSX against the design-language contract in `docs/frontend-design/principles-and-language.md`: focus visibility, control rhythm, icon semantics, hardcoded colors, and shipped-reference presence. Run it after any visible-UI change and after every DSH upgrade.

This builds first, copies built packages into a temporary profile, starts the official Harness Web scaffold, and runs the real journey with `/usr/bin/google-chrome` (override with `CHROME_PATH`).

The sandbox setup provisions Playwright's own chromium at that path when the base image ships no browser; a macOS development host has neither, so point `CHROME_PATH` at any real Chrome or Chromium binary — for example the Playwright cache's `…/ms-playwright/chromium-<rev>/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing` — and the runner fails at its first `access()` before any scenario otherwise. It cleans the temporary profile and Harness test files afterward.

There are three explicit preview/verification paths:

```sh
npm run preview:ui                         # keyless Team fixture
npm run test:browser                       # repeatable keyless browser acceptance
DEEPSEEK_API_KEY=... npm run preview       # real model interaction
```

`preview` and `preview:ui` use temporary profiles and storage and clean up on `Ctrl+C`. `preview` always uses the real DeepSeek adapter and fails when credentials are missing; it does not silently switch to replay. `preview:ui` uses a keyless route-only adapter whose fixture does not call a model; an accidental model request fails explicitly.

All three lanes stage this bundle and its declared dependency closure into a temporary profile, then name that staged copy as a profile package — the shape `dsh plugin add` leaves behind: a `file:` dependency, a link under the profile's own `node_modules`, and an entry in `dsh.profile.bundles`. The scaffold resolves plugin imports from a computed generation built out of `profile.layers`, so only a staged copy named there contributes the Team rows, and they come from the bundle's own `cordis.patch.yml`.

A command-line overlay is not an equivalent mount. The Host row's Human-profile form is written to the profile document, and the config editor rejects that write while a later layer (a home patch or a command-line overlay) declares the same row — `overridden by a home patch or command-line overlay` — so the form stays unwritable. A staged bundle the scaffold never names resolves neither its own rows nor its dependency closure: every Team row reports `failed to import` with no module-resolution error to read, and the keyless fixture then fails on an `undefined` `ctx.agentTeam`.

`test:browser` does not cover the two preview lanes, so boot them by hand after any change to scaffold composition or profile resolution.

The browser journey uses a deterministic keyless Host/Client driver. It covers Agent Inbox reading/replying, Human Project and Thread navigation, persistence after reload, and restoration of the ordinary DSH surface after leaving Team mode.

### Public turn-boundary feasibility verification

`packages/agent-team/tests/public-turn-boundary.spec.ts` is a reproducible isolated check of the public turn boundary a notification scheduler must rely on. It boots the real Cordis Loader, Agent registry, AgentLoop, Session store, and `team-member` preset over a throwaway home, then drives a Member with a deterministic in-memory adapter — no external credentials.

- Run it alone with `npx vitest run packages/agent-team/tests/public-turn-boundary.spec.ts`; it also runs under `npm test` and is pinned to the repository's certified DSH baseline (see [DSH release compatibility](../dsh-release-compatibility.md)).
- It records the real `session/event` stream (`turn/start`, `step/end`, `turn/end` with `reason.kind`) plus the adapter request count.
- It asserts an ordinary candidate exists only after a real `reason.kind=completed` `turn/end`: tool returns, `step/end`, and a serial `agent/turn-stopping` that steers an extra step produce none.
- It asserts a mixed Inbox claim takes a whole next-step batch plus one next-turn item in one step, and that `followup`, `inject`, and `send(next-turn,false)` drain rather than buffer.
- Limits: this is feasibility evidence for the public contract only — it does not implement or verify a production scheduler, makes no external-model or live-install claim, and passing it alone does not open the control domain (each of the four first-gate checks must pass independently).

### Public durability feasibility verification

`packages/agent-team/tests/public-durability.spec.ts` is a reproducible isolated check that the public Session durability surface can express the failure windows a notification scheduler must distinguish. It boots the real Loader, Agent registry, AgentLoop, JSONL Session backend and `team-member` preset over a throwaway store root, with a deterministic in-memory adapter.

- Run it alone with `npx vitest run packages/agent-team/tests/public-durability.spec.ts`; it also runs under `npm test` and is pinned to the repository's certified DSH baseline (see [DSH release compatibility](../dsh-release-compatibility.md)).
- It stops a driven Member at three stages and asserts they stay distinct: an injected message is a durable `agent/inbox/spliced` queue record with no `user/message` and no adapter request; a message claimed from that queue but rejected at `agent/pre-step` ends the turn `blocked` with no `step/start`, no `user/message`, and no request; only a `user/message` plus the request input record is admission to model input. That record is request input/metadata, not the public checkpoint policy's save barrier, which that policy waits on until a successful flush (verified in the 02d sub-ticket).
- It asserts `ctx.sessions.flush` returns `true` only when a durability listener participated and settled, that a no-listener store returns `false`, and that a rejecting listener makes it reject — `false` and a rejection are not trusted durable coverage.
- It reads the stored prefix through a separate in-process backend instance over the same store root — an in-process cold read, not a process-level hard restart — and asserts a buffered append / `turn/end` stays in memory only until a successful flush commits it, so an append is not presumed saved.
- Limits: feasibility only, and only the narrow in-process slice. The programmatic harness keeps the Team ledger in memory, and this check reads the Session prefix from a second in-process backend instance; it does NOT prove a process-level hard restart against a durable on-disk ledger — the 02 sub-tickets deliver that. No provider credential: admission proves in-process request input, never remote processing, execution, or Team read. Passing alone does not open the control domain.

### Public persistent-ledger reload verification

`packages/agent-team/tests/public-durability-persistent-reload.spec.ts` is the first 02 sub-ticket's normal save-and-reload check. It gives the real public composition a durable medium through a test-owned `ctx.storageDomain` seam: the Team ledger uses the vendored SQLite backend (WAL) and Session keeps real JSONL persistence, with no Host, Harness or loop change.

- Run it alone with `npx vitest run packages/agent-team/tests/public-durability-persistent-reload.spec.ts`; it also runs under `npm test` and is pinned to the repository's certified DSH baseline (see [DSH release compatibility](../dsh-release-compatibility.md)).
- It drives each of three Members with a real Team Thread Message committed through the public `startThread`, whose mention delivers the notice that the stage then acts on: a queued inbox splice (no `user/message`), a notice claimed then rejected at `agent/pre-step` (turn `blocked`, no admission, no request), and a `user/message` that reached request input; then flushes every Session with a participating real persistence listener before a normal dispose.
- Each target's real Message `messageRef` is asserted equal on both sides — the ledger operation `team/thread-started` (`data.anchor.messageRef`) and the Session notice (`source.teamFacts.messages[].messageRef`) — so the persisted Team fact and the controlled input are the same fact, not two stores that each hold some identity setting; those refs still resolve from both stores after a cold read and after the dispose/replay.
- A first fresh storage instance reads the committed SQLite operations and each Session prefix while the producer is still live; after the clean dispose a second fresh instance replays the ledger (validates, resolves the member) and the Session prefixes. Both match the pre-exit committed facts; the replayed ledger is the real domain, not a sidecar.
- Limits: this is a NORMAL dispose/flush reload. A clean shutdown cancels any still-un-admitted queued input (a trailing clear splice), reported rather than hidden; it is NOT a process-level hard exit, which the 02b–02e sub-tickets cover. There is no provider credential, so request input is in-process only. Passing alone does not accept the parent 02 ticket or open 03.

## Reading evidence

A reading answers exactly the predicate that produced it and nothing wider. Each rule below was learned from a counterexample reproduced in this repository, not from a preference.

- **A status word is not a fact.** "Remaining", "in progress" or "todo" in a plan or container table records the author's judgement at the time it was written. Before using one as work, re-read the mechanism (`git grep` the symbol) and the owning project's task board. A container marked "remaining" but already implemented produced a dispatched card and two Members measuring an existing module.
- **A citation is one executable command.** A file path with its package prefix, a line number, and the quoted text must be hit together by a single `grep`. A case name no command matches is a description wearing quotes; a path missing its package prefix sends the next reader's `sed` to a file that does not exist.
- **Read the assertion before citing a cell.** "Where the reading lands" is a predicate, not "a green cell is nearby". A criterion named for conflict can be satisfied by three cells that all pass and none of which answer conflict — the one failure mode where every command succeeds and the conclusion is still wrong.
- **Probe the mechanism, not the word.** A word-boundary probe answers "is this independent word present": `grep -rniE "\bstale\b"` reports zero for a module whose identifier is `FS_STALE_VERSION`, because `_` is a word character. Before concluding a capability is missing, ask how its name would be spelled.
- **Look on both sides before building one.** "Does this exist yet?" is two questions: the adjacent Harness checkout and this repository. A capability absent from the Harness (for example version-conditional commits) may already be implemented here, and answering only the Harness half turns a finished mechanism into "must build our own" — the most expensive way to repeat existing work.
- **An empty result proves nothing until the same command shows a non-empty one.** A zero from `git diff --stat`, a missing line in a log, and an empty `grep` share one shape: the instrument may be pointed at nothing. Run the same command against a pair known to differ first (a positive control); if that is empty too, the pathspec, ref, or object is wrong — not the absence real. Git pathspec `*` does not cross `/`, so a quoted `'packages/*/src'` reports zero for a change that exists; list paths explicitly or use `':(glob)packages/*/src/**'`.
- **"Merged" has two subjects.** The delivery — does `master` contain it — and the act — which tree the merge ran on. They need different commands: `git merge-base --is-ancestor <delivery> master` for the first, and `git rev-parse --abbrev-ref HEAD` before merging for the second. In a shared main checkout the branch a merge lands on is decided by whatever that tree had checked out, not by the command; and neither `porcelain 0` nor a line in `git log` proves either one.
- **"Closed" is the cell; "closed on the current candidate" is the cell plus its object.** Every reading names the object it was taken on, and every acceptance says whether that object is still current — two questions that render as one identical sentence. Four green cells still cannot be accepted when their run is bound to a superseded head or to a copied artifact directory: those are historical readings and must be recorded as such, with provenance. Only whoever ran the reading may declare it independent of the head; the criterion's author who does so invents a reason for the executor.
- **"Necessarily true" is reasoning, not a reading.** A predicate you can prove from the current code is exactly the one whose guard you have not yet removed, and its proof is the reason to run the removal, never an exemption from it. A negative assertion whose truth follows from the guard it sits beside has teeth only if deleting that guard turns the cell red — otherwise it is a statement shaped like a check. Write "I infer this cell cannot fail"; reserve "this cell has no teeth" for the run that shows it.
- **A number carries the base it was taken against.** A diff face, a file count and a full-suite total each mean something different per base, and every one of them renders as the same sentence. `git diff 5c828ccd..master` folded the delivery's own commit into the face, so a five-line source change read as "spec only"; `70 files / 612 cells` is the delivery container while `71 / 614` is the merged one, and both are correct. Name the two objects — the base the reading subtracted from, and the container it counted — or the number is a quote without a speaker.
- **A derived quantity is not a reading.** A window width, a delta, a ratio: each is computed from readings, so it has no measurement of its own to be checked against and no failure a knife can reach. A criterion written on a 47 ms window cannot be falsified — the window is the distance between two measurements, and only its ends exist (a flip at 45 ms on one machine, 60 ms on another). Cite the ends and say what the derived figure was computed from; never let a computed figure stand where a measured one belongs.
- **A criterion that can fail is not yet a criterion that holds.** Two values are the entry price: red and green must also be separated by more than the fixture's noise. A cell whose margin is tens of milliseconds is built on the scheduler — green today, red tomorrow, with no code change between. Repair it by measuring order instead of time: await the first read before allowing the commit, after which perturbing either delay leaves the reading unchanged.
- **Describe a cell by its own comment, not by the version you remember.** The landed cell already said "both halves are sequenced, not timed"; a criterion written from an earlier version's memory contradicted the file it named, and every number in it was right for an object that was not on the branch.
- **The shared checkout is for moving refs, not for taking readings.** Measuring a candidate does not need it: the comment gate imports only `node:` builtins, so it runs unchanged in any worktree copy. Checking out a candidate revision in the shared tree to measure it risks the next merge landing on that branch and buys nothing.

- **A digest is not a property of the bytes alone.** It also folds in the walk that picks the files, the root their paths print from, and the order they are hashed in: absolute paths pin a digest to one machine, the browser lane's `HOME` is a fresh `mkdtemp`, `LC_ALL=C` and locale collation sort differently, and an unpinned `xargs` splits filenames containing whitespace. Run `find . -type f -print0 | LC_ALL=C sort -z | xargs -0 shasum -a 256 | shasum -a 256` from the package root, twice, before calling the value a constant; two maps compared inside one run depend on no constant.

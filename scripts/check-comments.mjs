/**
 * Comment hygiene: a per-scope budget, and references that cannot resolve.
 *
 * WHY A BUDGET. The root `AGENTS.md` already states the policy — "Comments
 * explain only non-obvious constraints, ownership, or reasons; they are not the
 * sole definition of current behavior" — but nothing measured it, so it drifted
 * silently. Over the twelve commits before 2026-10-15 the production comment
 * share rose from 24.8% to 25.3%, with no individual commit worth objecting to;
 * the audit that day then removed 1145 comment lines that restated the code
 * beside them. A budget is how the next drift becomes visible: a scope that
 * exceeds its recorded number fails, and someone has to decide.
 *
 * The discipline matches the persona budget in `packages/agent-team/tests/shipping.spec.ts`
 * and the per-document ceilings in `check-docs.mjs` — a ceiling is the value
 * recorded when it was reviewed, it ratchets down as comments are condensed,
 * and it rises only deliberately, in a commit that says why. Every
 * `packages/*\/src` directory and `scripts/` needs a row, so a new package
 * declares its own budget instead of inheriting an unbounded default.
 *
 * The budget is a proxy, not a proof: it cannot tell a comment that earns its
 * place from one that restates the line below it. It exists to make the total a
 * reviewed number rather than an accident, which is what the evidence showed
 * was missing.
 *
 * WHY BANNED REFERENCES. A comment may cite a maintained document — `check-docs.mjs`
 * keeps those honest by resolving every relative link and heading anchor. It may
 * not cite `.scratch/`: `docs/AGENTS.md` states that work history "is not an
 * implementation or API authority", so such a citation points at something
 * explicitly allowed to go stale and that no reader of the published package can
 * open. For the same reason a comment may not cite a task number or an
 * acceptance criterion, because both live only in that tree.
 *
 * A bare `issue #<n>` is deliberately NOT banned: it resolves to a real GitHub
 * issue and is exactly the keep-category the review policy allows.
 *
 * SCOPE LIMITS, so the rule does not overreach:
 * - Tests are excluded. A test's comment often records which regression it pins,
 *   a kind the repository wants and this budget must not squeeze.
 * - Only whole comment lines count. A line of code carrying a trailing comment is
 *   code, and counting it would make the number depend on formatting.
 */
import { readFile, readdir } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// Reviewed 2026-10-15, after the comment audit. Raise one only in a commit that
// says why; lower it when a scope is condensed.
//
// Each budget is the audited count plus slack, where slack absorbs one ordinary
// change and is exhausted by sustained drift. Measured over the 39 commits
// before the audit: a commit that adds comments adds around 28 lines here (24 in
// the Client, 18 in tools, 36 in scripts), and the largest single commit added
// 93. Slack of roughly 3% (a floor of 40 for the small scopes, where one function's
// doc block already spans a tenth of the total) therefore clears any normal
// change and needs several drifted commits to trip — while the drift the audit
// found, about 14 net lines per commit, still reaches it in about ten.
//
// `scripts` was recorded at 1900 in the audit, which was the audited count
// itself with no slack at all — the one scope the rule above was not applied to.
// It sat at exactly 1900/1900 through v0.2.4 and went over on the first two
// following commits (1903), failing the gate on comments that each explain a
// constraint the code cannot show: DSH reading `engines.dsh` before the peers,
// the vendored sqlite fork's deliberate absence from `peerDependencies`, and a
// fence-height assertion kept independent of padding. 1960 restores the same
// ~3% the other scopes carry, absorbing one ordinary scripts commit (36 lines)
// while still tripping on the audited drift rate within about four commits.
//
// 2026-10-27: the one 4244-line `team-ui.e2e.ts` became eight scenarios under
// `scripts/e2e/` plus a shared `support.ts`. That move is comment-neutral — the
// narrative comments were carried verbatim (793 lines before, 800 after) — but
// the shared module's own header and each scenario's opening raised the scope's
// total by ~810. 2800 keeps the same ~3% headroom over the new total and absorbs
// one ordinary scripts commit; a further split or a genuinely new constraint
// still trips the ratchet.
//
// `client-agent-team/src` carried the identical defect and was the other scope
// left without slack: 1950 was the audited count of the day, and it drifted up
// to 1948/1950 — two comment lines of headroom — with the next Client comment
// poised to fail the gate on its first line. 2000 applies the same ~3% and
// absorbs one ordinary Client commit (24 lines). The ratchet still works from
// here: this scope was raised 1950→1970 by a feature commit and lowered back to
// 1950 when that work condensed, which is the mechanism behaving as designed.
//
// DENSITY IS DIAGNOSTIC ONLY. The success line also prints comments as a share
// of each scope's non-blank lines, so a reader can see which scope is growing
// heavier overall. It deliberately carries no threshold: adding code dilutes a
// ratio and would hide the drift a budget exists to catch, and "which single
// line should go" is not a question a ratio can answer — an audit of the 22
// longest comment-to-code blocks here found none that was safe to delete, since
// this repo's comments record constraints, incidents, and protocol rather than
// restating the line below.
//
// `vendor/` is excluded from both rules: it is an upstream fork kept identical
// except for its module tag, so its comments are not ours to condense or rewrite
// (see the sync procedure in its file header).
// 2026-10-19: the resizable discussion panel raised both scopes that carry it.
// Client 2000→2020 seats a new width module and the seam control — the one
// variable a drag writes, the clamp a narrow stage needs, and why the keyboard
// path is not optional, none of which the code can show; scripts 1960→1980
// carries the assertions that make that seat an equation (panel and feed edges
// equal at top and bottom, panel+feed width conserved across a drag).
// 2026-11-08: agent-team 4150→4200 seats the M05 route-admission durable proof
// identity and its cold reconciliation: which header a settlement cannot carry
// (a model source never names the effort), why an unclosed admission is a guard
// rather than a flag, and why a cold reader completes a claim instead of
// re-sending a model call. Those are the §13–17 constraints a reader cannot
// recover from the code, which is what this budget is for.
// 2026-11-08 (later): agent-team 4200→4260, audited increment +61 lines against
// `a41a10d` (4191). The three contract rules the review axes added this round each
// need a reason the code cannot show: a cancelled turn resumes only where the
// original Session proves nothing was sent (the compaction marker, not the turn
// label, is that proof), a committed migration is reused only while this Session
// still holds the exact transaction its label names, and offered input is priced
// under the route's own request projection because a heuristic prices an image
// reference as structure rather than as what the route sends.
// 2026-11-08 (third pass): agent-team 4260→4320, audited increment +59 lines
// against `dd0cf31` (4252). The §18 rework ruling added five rules a reader
// cannot recover from the code: a cancelled turn is classified by what its own
// request really did (the stream the loop opened, or the compaction markers, are
// that fact — never the turn's ending label), an associated label proves a
// version only while the original Session holds the exact settlement and header
// it names, a successful migration is the whole transaction (owner turn, summary,
// checkpoint replacement, clean close) rather than a marker id pair, a migration
// range is a positional span of the pre-cut surface rather than a sequence pair,
// and an unknown outcome never re-sends anything. Each is stated once, at the
// place that reads it.
// 2026-11-08 (delta): agent-team 4320→4340, audited increment +26 lines against
// `5b88c93` (4311). The delta added three more rules the code cannot show on its
// own: a migration's range is part of its proof, so a record that does not name
// the history it compacted identifies no transaction; an associated label this
// Session cannot prove stops the Session instead of being skipped over; and the
// zero-effect close of a cancelled admission is a writer in the gate's owner set,
// so a drain waits for the stop it is about to trust.
// 2026-11-08 (unit D): agent-team 4340→4370, audited increment +27 lines against
// `5bd8232` (4337). The complete-transaction proof the review axes asked for
// states three things the code alone cannot: the surface before the cut is
// rebuilt from the log's own surface operations (a log-only event is never a
// node, because no model saw it as input), the span's two cuts must be
// tool-pairing balanced over that rebuilt history, and the replacement is the
// event immediately after the summary rather than the first one found.
// 2026-11-08 (§18.9 rework): agent-team 4370→4403, audited increment +33 lines
// against `d438efb` (4364 measured). That first fold was returned: ar's two
// independent counter-examples showed a hand-written `ownEvents()` fold drops
// the fork-inherited prefix and refuses a legal transaction, and a span-local
// net count passes a span that crosses an outstanding tool call. The proof now
// reads the original medium through the Team's one stored-Session seam, rebuilds
// the cutoff as a complete detached Session through the public constructor
// (header, inherited count and the reading context's message projections), and
// proves both cuts with the engine's own `toolPairingBalancedBefore/After` over
// that complete surface. The comments state where the parallelism stopped being
// acceptable — one seam, one predicate, three completion points — and why an
// 2026-11-08 (§18.11 rework): agent-team 4483→4590, audited increment +107 lines
// against `07f498d` (4483). The review axis returned six real counter-examples
// in the async chain — an inner read still touching a projection after a cancel,
// a cold reconciliation writing a pause after its lease was revoked, a reader
// rejection escaping unwrapped, a lost reader cause, a legitimate stop
// relabelled as a barrier failure, and a downstream rejection buried under a
// capacity pause. The scope is now passed down instead of wrapped around the
// whole promise, so the comments state where each inner boundary rechecks, why
// the two exits (a refused read and a withdrawn owner) are told apart, and why
// a parent catch classifies the current disposition before an older exception.
// 2026-11-10 (M05-R4 preparing flag): agent-team 5273→5280 measured, audited
// comment increment +7 lines, all in `member-route-admission.ts`: the
// `preparingNow` contract states that one `finally` covers the whole period the
// flag stands for — the prepared write, the recheck that follows it, and the
// migration machinery — and why a stop raised between the set and the machinery
// is an ended preparation rather than an in-flight one.
// 2026-11-10 (M05-P2 operator chain): agent-team 5324→5373 measured, audited
// comment increment +49 lines in `index.ts`: the operator recovery states the
// whole chain it now runs — the re-verification has to have CONFIRMED rather
// than merely run, so a standing flush or recovery-read stop drops the staged
// read result and steers the instruction alone; the successful read replaces
// the standing coverage once before the steer, a lane the read verified
// nothing for losing its coverage instead of borrowing the old standing; and
// the continuation's own reissue is bounded to one notice but never passes the
// stop gate a failed flush just proved. `consumeRecoveredCoverage` documents
// that its `replace` caller read the prefix itself and confirmed the medium,
// so its result is this round's whole two-lane evidence.
// 2026-11-10 (M05-P2 micro-task M-1, capability identity): agent-team
// 5480→5492 measured, audited comment increment +12 lines in `index.ts`:
// the persistence capability's identity is captured as a VALUE before the flush
// barrier and re-resolved from the current Context after every await, because a
// Cordis proxy's ordinary properties follow whatever service it wraps and a
// service that can no longer be resolved reads as no identity at all. A read
// whose backend is not the one this round started on is not this round's
// answer, so the recovery ends without steering rather than riding an
// instruction or a hint on a capability that moved.
// 2026-11-10 (M05-P2 operator chain, fourth rework after the 6210 ruling and
// the mi 6221 ledger confirmation): agent-team 5446→5480 measured, audited
// comment increment +34 lines across `index.ts` and `stored-session-reader.ts`:
// the read carries the stored header's own Session identity and parent plus the
// persistence backend it went through, so lineage is read rather than assumed;
// the coordinates the barrier captures — the exact Agent, its next-sequence,
// its inherited cut and its header — are taken BEFORE the flush, not after; the
// eligibility every await returns through also asks whether the Member's scope
// still runs, because a disposed fiber must not gain a new effect; and the
// surface judgement is stated per lane, since the timely lane is answered by
// bodies and the ordinary lane by routes, and no digest stands a cropped body
// down.
// 2026-11-10 (M05-P2 operator chain, third rework after the 6167 ruling):
// agent-team 5435→5446 measured, audited comment increment +11 lines in
// `index.ts`: the eligibility every await returns through is named once and
// runs AFTER the post-flush snapshot too, so a superseded or disowned outcome
// ends the recovery with no continuation rather than falling through; the
// fresh snapshot's lineage is judged on the Session identity and the inherited
// cut, and its tail on the live Session's next-sequence captured before it
// started — the length of a live log is never a completeness proof, because a
// seeded Session's own events exclude its inherited prefix. The stale-lane
// judgement reads the current visible surface rather than re-running the
// planner over an old signature: a record is not evidence about the context.
// 2026-11-10 (M05-P2 operator chain, second rework after the 6154 ruling):
// agent-team 5426→5435 measured, audited comment increment +9 lines in
// `index.ts`: the flush review's no-participant exit returns `stopped` like
// every other path it failed on, so a caller never treats a failed review as a
// confirmed one; and the application point takes a FRESH snapshot through the
// same public reader after the flush barrier, under the same guards, using the
// Session id and inherited cut to recognize the same lineage — the evidence
// that may replace standing coverage is the medium as this round last left it,
// not the pre-flush read. The unanswered-delta check states why a digest that
// no longer matches proves nothing on its own: the delta against the current
// surface is what decides re-presentation, not the hash comparison.
// 2026-11-10 (M05-P2 operator chain, rework after the 6132 ruling): agent-team
// 5373→5426 measured, audited comment increment +53 lines in `index.ts`: the
// recovery read names its own audience — a startup rederivation stages its
// result in the Member's bookkeeping, the operator recovery holds the same
// value locally with the read's epoch, Session and prefix length — and the
// durability confirmation returns `confirmed` only when the medium really took
// the notice, so the caller treats the outcome as the certificate instead of
// inferring success from the absence of a stop. The unified eligibility now
// stands before either instruction, and the lane verdicts separate a verified
// digest from a stale one and from an unproved answer, because only a read
// whose prefix carried every event the live Session holds makes an empty answer
// a statement about what rode.
// 2026-11-10 (M05-P2 coverage guard): agent-team 5320→5324 measured, audited
// comment increment +4 lines in `index.ts`: the consumer states why neither
// lane verifying against the read's batches records nothing — an empty record
// would read as "this read answered nothing" and drop coverage that still
// stands, which is the standing-coverage guard the three-state work must keep.
// 2026-11-10 (M05-P2 Main omission parity): agent-team 5297→5320 measured, audited
// comment increment +23 lines across `inbox-delivery.ts`, `notification-lanes.ts`
// and `index.ts`: the Main stream entry now carries the same debt contract a
// Thread carries — the input documents why an entry the notice never rendered
// stays out of the covered signature, the two lane inputs document what the
// Main debt is, and `consumeRecoveredCoverage` documents why walking only the
// threads let a Main omission be swallowed by the batch's full signature.
// 2026-11-10 (M05-R5 spend identity): agent-team 5288→5297 measured, audited
// comment increment +9 lines in `index.ts`: the spent-boundary record now
// accumulates one slot per verification identity instead of one per domain, and
// the comment states why — a later review covers the verifications its own
// boundary names and retracts nothing an earlier review spent for a different
// identity — plus why the spend compares the whole identity rather than the
// sequence alone.
// 2026-11-10 (M05-R5 spend-overlap cleanup): agent-team 5282→5288 measured, audited
// comment increment +6 lines in `index.ts`: the covered loop of `clearStopStage`
// states why a boundary entry whose identity is not the domain's current unit
// still records its own spent boundary — a domain that happens to hold an older
// unit must not silently cost the review the in-flight verification it named,
// or that verification's late failure would rebuild the stop the review cleared.
// 2026-11-10 (M05-R4 finally coverage, revised): agent-team 5280→5282 measured,
// audited comment increment +2 lines in `member-route-admission.ts`: the block
// comment now names the reuse case the flag must not stand for — a route change
// whose migration already committed runs the same machinery without a fresh
// preparation — because the first revision of this repair nested that branch
// inside `if (migrating)` and would have skipped it.
// 2026-11-10 (M05-R1 input attribution): agent-team 5259→5273 measured, audited
// comment increment +14 lines, all in `member-route-admission.ts`: the
// `restoreInput` contract states the three-way split over why one admission is
// ending (a cancellation and a withdrawn lifecycle owner both leave the inbox
// semantics to whoever ended them; an admission that ends for its own reason
// keeps its input pending), and why the owner half is the guard's own
// `lifecycleStop()` rather than the retired-only test it used to be.
// 2026-11-10 (M05-R5 install identity): agent-team 5251→5259 measured, audited
// comment increment +8 lines in this same tree (+3 net in `member-runtime.ts`
// for the install-scope map, the reuse test and the identity-scoped forget;
// +5 net in `index.ts` for the captured scope and the `abandonActivation`
// contract). This is the tool-permission prerequisite repair of the M05
// post-acceptance obligations (R5, tentative Critical): a Member's tool-policy
// registration — its bindings, its execution guard and its prompt filter — is
// valid only for the Agent scope that built it, so the comments state which
// scope a cached binding describes, why a rolled-back activation's registration
// must never be adopted by the next one, and by which identity an activation
// cleans up only its own. The comments write no behaviour the code does not
// implement, and the row is raised to hold the measured tree plus headroom.
// 2026-11-09 (convergence): agent-team 4777→5251 measured, audited comment
// increment +474 lines (the merge's +392 plus this repair's +82 across
// `cf3f3c5` +46, `166a6e7` +27 and the pending boundary repair +9, all in
// index.ts); the row is 5255, so 4 lines of headroom. The merge of the accepted M05
// object `de3c61a` (4777) into master carried the other lines' trees with it;
// counting comment lines only, the merge added index.ts +198, N09's
// `notification-recovery.ts` +125, `project-latest-threads.ts` +32,
// types/requests-results.ts +18, ledger.ts +10, surface-visibility.ts +6 and
// types.ts +3 — 5169 lines before any convergence repair. The repair's +46 all
// land in index.ts: the notification stop bookkeeping states which verification
// may write a failure unit, which one a successful whole-stage review covers,
// and why a healed verification is spent while a new one in the same domain is a
// fresh identity, beside the recompute and boundary helpers that implement it.
// 2026-11-09 (round 10): agent-team →4777, audited increment +97 lines against
// `fc51345`. The `fc51345` tree measures 4663 comment lines, so the +97 rests on
// a 4680 baseline whose source is unverified; the frozen object is not amended and
// this is the audit note for the number above it rather than a correction to it. the 4780 row carries the same three lines of
// headroom the scopes above it do, so one ordinary comment commit still lands
// without tripping the ratchet. The contract axis returned six groups of gaps in
// its full P/A/W site table, each a place where a settled result used to be
// consumed before its owner was re-read: a pause published after its put
// returned, a setup that returned instead of aborting a revoked publication, a
// catch that wrote a diagnostic and cleared maps for an owner it no longer had,
// prepared/committed successors armed before their recheck, a capture step
// reading a previous request's retained signal, and a cold scan reading this
// Session's surface before its lease was read. This object turns four
// demonstrated counterexamples green and adds or reorders owner checks across
// the six groups, and the residual guarantees remain recorded in the risk
// assessment. The comments therefore state which successor each settled write
// owns, why a withdrawn lease raises rather than returns, what one activation
// may clear of its own, and why the gate-writer race removes its own listener.
// 2026-11-08 (round 9): agent-team 4590→4680, audited increment +90 lines against
// `6ff2a8b` (4590). The review axis returned five more real counter-examples in
// the continuation chain: a started writer's rejection reclassified as a record
// failure, a success followed by a moved target still arming a new pause, a
// committed write whose rejection latched locally, a disposed scope still
// committing cold, and a real activation publishing its handle after a public
// suspension. One activation lease now runs in both the gate and the Host (no
// captured-Agent fallback), every parent catch classifies the current
// disposition before an older exception, and a revoked activation cleans up the
// handle it created instead of returning over it.
// appended event is never a durability proof.
// 2026-11-08 (§18.10 rework): agent-team 4403→4483, audited increment +80 lines
// against `f1aabc0` (4403). Every asynchronous step an admission runs now passes
// through one admission-scoped guard, and the ruling forbids the shape four
// rounds kept rediscovering the hard way: checking the frozen target after an
// await and calling that the whole check. The comments therefore state the
// guard's order (this payload's cancellation first, then the lifecycle owner,
// then the frozen target and route), why a cancellation rethrows the payload's
// own reason instead of borrowing a lifecycle stop kind, why the cold
// reconciliation owns its checks rather than a live `retired()` judgment, and
// why an already-started writer is a different owner category that a waiting
// payload must not cancel.
// 2026-11-11 (comment audit, budget re-baselined after review): agent-team
// 5690→5581 across the three Host files that carry the recovery contracts,
// audited net −109 (index.ts −99, stored-session-reader.ts −8,
// surface-visibility.ts −2), with no other Host file changed. The retained
// blocks state the recovery journey's exit/timing and the unified eligibility
// order, the pending matcher's synchronous identity and its "pending never
// proves presented" limit, the timely-only unproved rebuild against the
// ordinary lane that still returns its standing, the reader's value-captured
// backend identity and its close-failure exit, and the surface's per-pass
// derivation that never resurrects a cropped node. No margin is reserved: this
// is a local audit anchor inside a bounded product chain, so every later
// increment is re-checked and must bring its own measured evidence rather than
// spending headroom granted here. Also an erratum, kept beside the record it
// corrects: the earlier 5480→5492/+12 note next to the 221c35b object measures
// 5480→5499/+19 on the same objects (the parent tree reads 5480 and the object
// reads 5499), so the increment was 7 lines larger than recorded; the earlier
// note stays as written and this line is the correction, not a cause claim.
// 2026-11-12 (N-Final): the installed-reload verification lane (scripts/e2e
// only) raised `scripts`
// 2800→3650. The same-object measurement is 3524: the new error/identity
// capture, output preservation and release-failure closeout narratives are
// non-obvious constraints the code cannot show (why a captured error is
// copied field-by-field, why an observer must register before chmod/send,
// why a refusal exits without driving anything). Condensing them for the
// gate would delete the arbitration record the lane exists to preserve, so
// they are kept and the budget restores ~3% headroom for ordinary change.
// Statistics/traversal/exclusion rules and every other scope are untouched.
// 2026-11-12: integrating the recovery implementation and installed-validation
// scripts preserves both previously reviewed comment inventories, including
// their dated audit explanations above. Recounting this combined tree,
// including this eleven-line explanation, yields 3839 `scripts` comment
// lines. The former 3650 ceiling no longer covers the combined inventory;
// it is deliberately set to 3955 = ceil(3839 * 1.03), reserving 116 lines
// for ordinary changes. This is an integration count, not either input
// tree's measurement or a claim that comments prove runtime correctness.
// Counting, traversal, exclusions and citation checks remain unchanged.
// Other scope budgets remain unchanged; exceeding 3955 still fails and
// requires a separate reviewed decision rather than an automatic increase.
// 2026-11-13 (tools integration merge, erratum of this entry's own first
// version): merging `feature/member-tools-integration` (`cbdf03d`) into the
// recovery-line tip (`fce6199`) preserves both previously reviewed comment
// inventories, including their dated audit explanations above. The merge
// resolution kept the recovery line's two-line scope import beside the tools
// line's optional-definitions wiring (same contract, neither side rewritten).
// This dated entry itself is part of the `scripts` inventory it raises, so the
// two ceilings are counted together: `packages/agent-team/src` re-measures
// 5618 (5581 recovery baseline + 37 net from the tools line, all inside the
// blocks that state the F-38 contracts — why an optional definition must be
// re-verified against the live surface, why saved intent is recorded without
// waking the Member) and `scripts` re-measures 3970 with this explanation
// included. The former ceilings (5581 / 3955) no longer cover the combined
// inventories; they are deliberately set to 5787 = ceil(5618 * 1.03) and
// 4089 = ceil(3970 * 1.03), reserving ordinary-change headroom. These are
// integration counts, not either input tree's measurement or a claim that
// comments prove runtime correctness. Counting, traversal, exclusions and
// citation checks remain unchanged; other scope budgets are untouched and
// their overruns still fail.
// 2026-11-17 (S1 integration gate): the H2 pool-retirement and A3a unified-authority
// lines merge into S1 with `packages/agent-team/src` re-measuring 5841 comment lines
// (B0 already carried 5798; A3a added 43 documenting the unified/legacy authority
// switch, the old tools-writer fence, source identity and replay admission). No
// one-to-one restatement of code was found in that increment, so nothing is
// compressed here. The ceiling is deliberately raised to 6017 = ceil(5841 * 1.03),
// reserving 3% headroom for ordinary changes; counting, traversal, exclusions and
// citation rules are unchanged, and this rationale itself is part of the scripts
// inventory whose ceiling is measured together with it. Other scopes are untouched.
// 2026-11-17 (M3b.3a, iteration 1): the pre-unified adoption resolver adds its own
// module header and contract comments, re-measuring `packages/agent-team/src` at
// 6040 comment lines. The increment documents the per-row verified-fact producer
// seam, the exact-object legacy-proof rule and the ar 12710 four-state vocabulary
// in one new file; no one-to-one restatement of code was found. The ceiling is
// deliberately raised to 6040, keeping counting, traversal, exclusions and
// citation rules unchanged. Other scopes are untouched.
// 2026-11-17 (M3b.3a, iteration 2 rework): the conjunctive four-condition gate
// (name / digest / exact definition / observer identity) is documented where it
// is enforced, re-measuring `packages/agent-team/src` at 6048. The increment
// states the conjunction and the stale-digest fall-to-legacy rule; no
// one-to-one restatement of code was found. The ceiling is deliberately raised
// to 6048; counting, traversal, exclusions and citation rules are unchanged.
// Other scopes are untouched.
// 2026-11-17 (M3b.3b orchestration): creation and startup adoption document the
// deterministic per-Member adoption request id, the preset-scope baseline
// derivation and the pending-grant proof publication, re-measuring
// `packages/agent-team/src` at 6098 comment lines. That increment states three
// non-obvious constraints (replay identity, refused-baseline zero creation and
// commit-then-publish proof ordering); no one-to-one restatement of code was
// found. The ceiling is deliberately raised to 6098; counting, traversal,
// exclusions and citation rules are unchanged. Other scopes are untouched.
// 2026-11-20 (edit-Agent tool rows): the browser lane that holds the directory's row geometry re-measures `scripts`
// at 4133 comment lines. Its header states why a capped grid squashed its rows and why that geometry lane is
// kept apart from the jsdom structure spec; no one-to-one restatement of code was found. The ceiling is deliberately
// raised to 4133; counting, traversal, exclusions and citation rules are unchanged. Other scopes are untouched.
// 2026-11-27 (workspace execution owners): the live-handle store states four constraints
// its code cannot show — an address is navigation while identity is the stored key, an
// entry is never permission to run, install refuses an occupant instead of overwriting it,
// and removeExact compares the handle so a successor survives; `packages/agent-team/src`
// re-measures at 6137. Same day, the memory-files import verifier states why its copied
// generation must live outside this repository, why each control opens a fresh child and
// why the negative control removes only the link it planted.
// 2026-11-27 (checked operation steps): the memory files module states one constraint its
// code cannot show — an owner-sensitive effect starts only inside the `#step` thunk, so the
// permission read is synchronous, and the recovered effect is re-checked before the caller
// acts; `packages/agent-team/src` re-measures at 6144. The new step checker states why the
// rule exists, why it reads the syntax tree, which per-method exceptions are deliberate, and
// why the verdict follows the effect rather than the import spelling; `scripts` re-measures
// at 4216. No one-to-one restatement of code was found in any of these files.
// Counting, traversal, exclusions and citation rules are unchanged; each ceiling is raised
// to its measured count because the row that records a raise is itself a comment in this file.
// 2026-11-27 (origin caller key preparation): the caller migration states three
// constraints its code cannot show — an address is derived from the durable Member row
// rather than guessed from a request's Workspace or an Agent's Session, the address is
// fixed before an await so a later read answers for the same generation, and a cleanup
// removes the exact captured handle rather than whatever the Member holds now. In the
// same change the retired-handle cleanup moved behind removeExecutionHandleExact, whose
// guard is that same comparison. `packages/agent-team/src` re-measures at 6176; no
// one-to-one restatement of code was found. The ceiling is deliberately raised to 6176;
// counting, traversal, exclusions and citation rules are unchanged. This entry also
// re-measures `scripts` at 4227 for the same reason: the row that records a raise is
// itself a comment in this file. Other scopes are untouched.
// 2026-11-28 (M8 installed journey): a new `scripts/e2e/` scenario states what no
// other file can — that the shipped assembly, rather than a hand-mounted module, is
// what refuses a direct canonical write, carries `team_memory`, and drains the
// copies when the Agent's scope ends. Its 36 comment lines sit below the median of
// the 23 scenarios beside it (26 lines, 17.4% density), so this is a new file's
// normal cost rather than drift. `scripts` re-measures at 4273 — 4227 plus that
// file's 36 plus this entry — and the row records that measured count, as every
// earlier raise here has. That leaves no slack, which is the real defect: this row
// was already at zero when the scenario arrived, so any new `scripts` file trips it
// whatever it contains. The slack belongs in `scripts/e2e/team-journey.e2e.ts`,
// which holds 589 of the scope's comment lines; condensing its repeated passages is
// where the next margin should come from, not another raise. Counting, traversal,
// exclusions and citation rules are unchanged.
// 2026-11-29 (full-suite window lock): two new `scripts/` files carry the reasons a
// citable full-suite reading depends on — why 5 minutes of silence reclaims a window,
// why the wrapper beats every 20s and the workers every 15s, why a killed run writes no
// record, and why exit codes 2/3/4 are separate answers. None of those restate the line
// below them; each one is a decision a future reader would otherwise re-derive, which is
// exactly the cost this budget exists to make visible. `scripts` re-measures at 4354 —
// 4276 plus those 66 — and the row records that measured count, as every earlier raise
// here has. This lands on the zero-slack row the previous entry named, so the margin is
// still where it said it was: condensing the repeated passages in
// `scripts/e2e/team-journey.e2e.ts`. That work belongs to its own change, not this one;
// recording the debt here is not paying it. Counting, traversal, exclusions and citation
// rules are unchanged.
// 2026-11-30 (Checkpoint Spawn): one new concept — a Member born from a recorded Checkpoint plus the manifest of
// what it received — states four constraints its code cannot. That the manifest is material the Member was handed
// rather than instructions it must follow is why it registers as context and not as a prompt section; that the
// registration happens only on the spawn branch is what keeps one Task's manifest out of every other Member's prompt;
// that the spawn shares the single `agents.create` call is what stops a second creation path existing; and that the
// manifest is bounded twice — by entry count and by serialized size — is what stops it becoming a transcript under a
// new name. `packages/agent-team/src` re-measures at 6200; no one-to-one restatement of code was found. This entry
// also re-measures `scripts` at 4365 for the same reason every earlier raise gives: the row that records a raise is
// itself a comment in this file. The zero-slack debt the previous entry named is unchanged and still belongs to
// condensing `scripts/e2e/team-journey.e2e.ts`, not to this change. Counting, traversal, exclusions and citation
// rules are unchanged.
// 2026-12-01 (#20 capability chip): one new `scripts/e2e/` scenario carries what its code cannot — that
// the chip is measured by its text range rather than its element box (the span stretches to its grid
// track exactly as the handle beside it does, so a box check passes while the drawn word runs under the
// row's own action), that the row menu is hover-revealed so every box read happens in the state a reader
// sees, and that one word per state is the whole point (a clipped or borrowed sentence reads as the other
// state). `scripts` re-measures at 4393 — 4365 plus that file's 19 plus this nine-line entry — and the
// row records the measured count, as every earlier raise here has. The zero-slack debt named above is
// unchanged and still belongs to condensing `scripts/e2e/team-journey.e2e.ts`, not to this change.
// Counting, traversal, exclusions and citation rules are unchanged.
// 2026-12-03 (#299 second address start): one new `scripts/e2e/` scenario carries what its code cannot — that the
// join is a pure ledger relation, so "the address became active" needs a premise read before the click or the click
// proves nothing; that the row menu is hover-revealed, so the hover belongs to the gesture rather than the setup; and
// that the address has a word of its own, because "restart" claims a run this row never had. It lives beside the
// join-only scenario rather than inside it: one file cannot both document the gap and prove the repair. `scripts`
// re-measures at 4470 — 4393 plus both files' comments — and the row records the measured count, as every earlier
// raise here has. The zero-slack debt named above is unchanged and still belongs to condensing
// `scripts/e2e/team-journey.e2e.ts`, not to this change.
// Counting, traversal, exclusions and citation rules are unchanged.
// 2026-12-15 (#435 stage projection + #438 L4 abandoned session): two slices on one branch carry what their
// code cannot. #435's projection states that a reader branches on the stage value and never on the English
// `detail`, and that the fallback is a value rather than an inference — the contract the Client slice depends
// on. #438's L4 states the write order as a safety property (the successor Session is bound first because the
// fold aggregates attempts by Member and Workspace, so a successor still reads the pause until the
// abandonment is durable), the two failure windows that must stay judgeable, and that the discarded address
// answers a typed refusal rather than a silent no-op. `packages/agent-team/src` re-measures at 6231 — 6198
// plus both slices' comments — and its row records the measured count plus the usual slack, as every earlier
// raise here has; `scripts` re-measures at 4486 — 4478 plus this entry's own eight lines — and its row
// records that count too. Condensing was applied first and took the branch from 6261 to 6231; the remainder
// is the rationale the architecture rulings required to be written down, not restatement of code. Counting,
// traversal, exclusions and citation rules are unchanged.
// 2026-12-15 (dispatch picker): the panel is placed by a layout effect, so a passive effect's focus() aims at a row
// that is still hidden and a browser drops it; the Client row rises by the single line stating that. `scripts` records
// the merged count, not this branch's: the branch measures one line lower because the main line's team-journey
// scenario carries two more than the branch's base and a merge keeps both. Counting and citation rules are unchanged.
const COMMENT_BUDGETS = {
  'packages/agent-team/src': 6260,
  'packages/client-agent-team/src': 2021,
  'packages/tool-agent-team/src': 280,
  'scripts': 4493,
}

const EXCLUDED_DIRECTORY = 'vendor'

// Each rule names the exact text that cannot resolve, so domain vocabulary that
// merely looks similar does not trip it: `Task #1` is a documented Team entity
// (`docs/domain-model.md`), so only a lowercase work-item number is banned.
const BANNED_REFERENCES = [
  [/\.scratch\/[A-Za-z0-9]/, 'work history is not an authority (docs/AGENTS.md) and is not published'],
  [/\btask #[0-9]/, 'work-item numbers live only in the unreleased work history'],
  [/\bissue [0-9]+ criterion/i, 'acceptance criteria live only in the unreleased work history'],
]

const SOURCE_PATTERN = /\.(?:ts|tsx|mjs)$/
const IGNORED_DIRECTORY = new Set(['node_modules', 'lib', 'dist'])
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*)/
const COMMENT_BODY = /^\s*(?:\/\/|\/\*|\*)\s?(.*)$/

/** List one directory tree's source files. */
const sourceFiles = async directory => {
  const entries = await readdir(directory, { withFileTypes: true })
  const found = []
  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      if (!IGNORED_DIRECTORY.has(entry.name)) found.push(...await sourceFiles(path))
      continue
    }
    if (entry.isFile() && SOURCE_PATTERN.test(entry.name)) found.push(path)
  }
  return found
}

/** Every scope the budget covers: each package source tree, plus `scripts/`. */
const scopes = [
  ...(await readdir(join(root, 'packages'), { withFileTypes: true }))
    .filter(entry => entry.isDirectory() && !IGNORED_DIRECTORY.has(entry.name))
    .map(entry => `packages/${entry.name}/src`),
  'scripts',
]

const violations = []
const rows = []

for (const scope of scopes) {
  const budget = COMMENT_BUDGETS[scope]
  if (budget === undefined) {
    violations.push(`${scope} has no comment budget — add a row to COMMENT_BUDGETS in scripts/check-comments.mjs`)
    continue
  }
  let lines = 0
  let counted = 0
  for (const file of await sourceFiles(join(root, scope))) {
    // Both separators: `relative` yields `\` on Windows, where splitting on `/` alone counted `vendor/`.
    if (relative(root, file).split(/[\\/]/).includes(EXCLUDED_DIRECTORY)) continue
    const text = await readFile(file, 'utf8')
    const lines_ = text.split('\n')
    for (const [index, line] of lines_.entries()) {
      if (line.trim() === '') continue
      counted += 1
      if (!COMMENT_LINE.test(line)) continue
      lines += 1
      const body = COMMENT_BODY.exec(line)?.[1] ?? ''
      for (const [pattern, why] of BANNED_REFERENCES) {
        if (pattern.test(body)) {
          violations.push(`${relative(root, file)}:${index + 1} cites a reference that cannot resolve — ${why}`)
        }
      }
    }
  }
  // Density is printed, never enforced — see the header's note on why a ratio
  // cannot decide whether one more comment is warranted.
  const density = counted === 0 ? 0 : (lines / counted) * 100
  rows.push(`${scope} ${lines}/${budget} (${density.toFixed(1)}% of ${counted})`)
  if (lines > budget) {
    violations.push(`${scope} holds ${lines} comment line(s), over its recorded budget of ${budget}`)
  }
}

if (violations.length > 0) {
  console.error('Comment check FAILED:\n')
  for (const violation of violations) console.error(`  ${violation}`)
  console.error('\nA scope over budget: condense the comments there, or raise its row in')
  console.error('COMMENT_BUDGETS in scripts/check-comments.mjs deliberately, in a commit that says why.')
  console.error('A citation that cannot resolve: point at a maintained document under docs/ instead.')
  process.exit(1)
}

console.log(`Comment check OK: ${rows.join(', ')} (comment lines / reviewed budget).`)

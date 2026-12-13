# Upstream proposals

Everything pikit works around in Pi's packages, written down so that none is lost. Each entry says
what is wrong, how we know, what pikit does meanwhile, and what we would ask for. Each is opened
upstream (`earendil-works/pi`) only when the owner decides, following [how to send](#how-to-send).

When Pi ships one, delete its workaround in pikit (MANIFESTO, principle 1) and mark it **shipped**
here with the Pi version.

| # | Package | Proposal | Hurts pikit | Priority | Status |
|---|---|---|---|---|---|
| 1 | pi-durable | [Next due time of sleeping work](#1-next-due-time-of-sleeping-work) | Durable Objects stall after eviction | **high** | **shipped** in pi-durable 1.4.0 (durable sleeps, `inspect()`'s `sleeping`, `Harness.wake()`, `onWake`; [#10325](https://github.com/earendil-works/pi/issues/10325), [#10857](https://github.com/earendil-works/pi/issues/10857), [#10535](https://github.com/earendil-works/pi/issues/10535) closed completed): checkpoint reading and `suspend` removed ([file](pi-durable-next-wake.md)) |
| 2 | pi-durable | [Queued inputs stuck after a failed run](#2-queued-inputs-stuck-after-a-failed-run) | A message is never answered until the user writes again | **high** | **shipped** in pi-durable 1.4.0 as `settings.afterFailedRun` (not sent by pikit), for runs the model failed; a faulted or orphaned run still keeps its inbox, by design. The inbox kick is removed ([file](pi-durable-inbox-after-failure.md)) |
| 3 | pi-durable | [Caller context values reach tools](#3-caller-context-values-reach-tools) | Multi-tenant isolation, tracing | medium (high for multi-tenant) | draft (here); tracing partly solved in 1.4.0 (trace carriers on submissions and tasks) |
| 4 | pi-durable | [Several writers per storage](#4-several-writers-per-storage) | Replicas, Postgres as a shared store | medium | draft (here) |
| 5 | pi-durable | [Per-conversation scheduling scope](#5-per-conversation-scheduling-scope) | Servers holding many conversations | medium | draft ([file](pi-durable-scheduling-scope.md)) |
| 6 | pi-durable | [Provider session id](#6-provider-session-id) | Prompt-cache cost on long chats | medium | **shipped** in pi-durable 1.0.2 ([#10424](https://github.com/earendil-works/pi/issues/10424)) |
| 7 | pi-durable | [Table prefix for `SqliteStorage`](#7-table-prefix-for-sqlitestorage) | Generic table names in a shared database | low | **shipped** in pi-durable 1.3.0 ([#10937](https://github.com/earendil-works/pi/pull/10937)): pikit's tables are `runtime_pi_*` |
| 8 | chord | [Foreign parent's `abortSignal`](#8-chord-foreign-parents-abortsignal) | A bridge (`toChord`) in the adapter | low | **declined** ([#10189](https://github.com/earendil-works/pi/issues/10189), `no-action`) |
| 9 | chord | [`esbuild` only for the bundler](#9-chord-esbuild-only-for-the-bundler) | An unused dependency installed everywhere | low | **solved** in chord 1.2.0, which depends on `typebox` instead (the issue, [#9225](https://github.com/earendil-works/pi/issues/9225), was declined) |
| 10 | chord | [A stability statement](#10-chord-a-stability-statement) | Why Chord stays out of `@pikit/core` | low | draft (here) |
| 11 | pi-mcp | [`StreamableHttpTransport` on Workers](#11-pi-mcp-streamablehttptransport-on-workers) | A `fetch` wrapper in the adapter | low | **shipped** in pi-mcp 1.0 ([#10188](https://github.com/earendil-works/pi/issues/10188)) |
| 12 | pi-ai | [A default for `select` login prompts](#12-pi-ai-a-default-for-select-login-prompts) | Non-interactive logins broke on 1.0 | low | note (here) |
| 13 | pi-durable | [Settlement order and run identity on submissions](#13-settlement-order-and-run-identity-on-submissions) | Nothing now: pikit groups runs exactly itself | low (nice to have) | not to send |
| 14 | pi-ai | [Provider SDKs as hard dependencies](#14-pi-ai-provider-sdks-as-hard-dependencies) | Every project installs every provider's SDK | low | **declined** ([#2297](https://github.com/earendil-works/pi/issues/2297), [#5053](https://github.com/earendil-works/pi/issues/5053)): not to send |
| 15 | pi-durable | [`abortSubmission` with a reason](#15-abortsubmission-with-a-reason) | `abandon` repeats `abortSubmission` with its own reason | low | note (here) |
| 16 | pi-durable | [No time on a submission](#16-no-time-on-a-submission) | pikit keeps admission times in `pikit.admissions` | low | note (here) |
| 17 | pi-durable | [Conversations newest first](#17-conversations-newest-first) | The dashboard reads every page to show the latest conversations first | low | **partly shipped** in pi-durable 1.1.0 ([#10546](https://github.com/earendil-works/pi/issues/10546)): newest first by creation, not by last activity |
| 18 | pi-durable | [Idle-context timer on workerd](#18-idle-context-timer-on-workerd) | A Durable Object would stay alive ten minutes after each run | medium | **shipped** in pi-durable 1.4.0 (not sent by pikit): retention timers are declined in Workers; `WORKERS_SETTINGS` removed |
| 19 | pi-ai | [OAuth refresh and `toAuth` in a bundle](#19-pi-ai-oauth-refresh-and-toauth-in-a-bundle) | A Worker carries every OAuth flow to use one subscription | medium | draft ([file](pi-ai-oauth-static-load.md)); worked around in the adapter (`oauth-flows.ts`) |
| 20 | pi-durable | [Request size and images](#20-request-size-and-images) | A thread of images runs a Durable Object out of memory | **high** | draft (here); [#10162](https://github.com/earendil-works/pi/issues/10162) open, [#12946](https://github.com/earendil-works/pi/issues/12946) auto-closed; pi-ai 1.8.0 detects another overflow, but `images.ts` and `compaction.ts` stay |

Contributions we could offer instead of asking: a Postgres backend of pi-durable's `Storage`
([storage-postgres](../../features/storage-postgres.md)). A Durable Object example is no longer one:
pi-durable 1.1.0 ships `openDurableObjectSqliteStorage`. pikit keeps `storage-do` +
`openDurableStorage`, because pi's adapter queues its own work on `ctx.storage` apart from
`storage.sql`'s line, which pikit's own tables share (1.3.0's adapters share that queue among Pi's
own storages, and host tables join it only through Pi's adapter, which `storage.sql` does not import). pi-durable ships its own `ExecutionEnv` suite (`createEnvConformance`); pikit runs it and keeps only the cases it
lacks (`packages/pi-adapter/src/testing/execution.ts`), which could be offered to it.

Re-checked against Pi 1.10.0 (2026-12-12, pikit went from 1.6.0 to 1.10.0): no workaround to remove.
For 20, [pi-ai](https://github.com/earendil-works/pi/blob/v1.10.0/packages/ai/CHANGELOG.md) now
recognizes OpenCode Go's request-size error, but there is still no image budget across a request.
For 3 to 5, 13 and 15 to 17, [pi-durable](https://github.com/earendil-works/pi/blob/v1.10.0/packages/durable/CHANGELOG.md)
renamed `submit(tx, draft)` to `admit(tx, draft)` without adding caller attributes, run identity or
timestamps. There is still one writer, `resume()` is Session-wide, `abortSubmission` takes one id
and no reason, and scans have no last-activity order. For 12 and 19, `select` still has no default
and the OAuth loader still reads `import.meta.url`. For 10, [Chord](https://github.com/earendil-works/pi/blob/v1.10.0/packages/chord/CHANGELOG.md)
lists breaking changes in every release since 1.6.0, including both patches (1.6.1 and 1.9.1);
its README makes no semver promise for the entry points. [pi-mcp](https://github.com/earendil-works/pi/blob/v1.10.0/packages/mcp/CHANGELOG.md)
still calls `fetch` without a receiver (11).

Re-checked against Pi 1.6.0 (2026-11-20, pikit went from 1.5.0 to 1.6.0): every proposal open above
stands, and no issue was opened, shipped or declined for them since 1.5.0. pi-durable 1.6.0's signals,
parking tools, gates and `onAbort: "keep"` change none of them (a signal wakes one task, it does not
carry a caller's values to tools, nor time or order submissions); pi-ai 1.5.1's `lazy-oauth`
(`registerLazyOAuthFlows()`) may replace pikit's static registration of every flow for 19, still to
be tried in a wrangler bundle; Chord 1.5.1 made v2 its root (`Context` now only from `./context`,
`JsonValue` and `copyJson` from `./json`, the watch types from `./watch`: the adapter's imports
moved) and 1.6.0 adds 3 more breaking changes, still with no stability statement.

Re-checked against Pi 1.5.0 (2026-11-05): pi-durable 1.4.0 shipped proposals 1 (durable sleeps and
`Harness.wake()`/`onWake`), 2 (`settings.afterFailedRun`) and 18 (retention timers declined in
Workers), and its telemetry carries a trace across queued inputs and reopened tasks (part of 3).
Proposals 4, 5, 10, 12, 15 to 17 and 19 stand: 1.5.0's group commit, deferred progress commits,
read-only Harness and `Conversation.submit(tx, draft)` change none of them (a read-only Harness is a
viewer, not a second writer; `submit(tx, draft)` admits inside a host's commit, it does not time or
order settlements); pi-ai's `lazyOAuth` loader still reads `import.meta.url` (`auth/oauth/load.ts`);
Chord 1.5.0 broke its API again (pi-schema instead of TypeBox) and adds an experimental
`./next`, still with no stability statement.

Re-checked against Pi 1.3.0 (2026-10-20): proposals 1 to 5, 10, 12, 15 to 19 stood as they were
(pi-durable 1.3.0 changed its SQLite storage, the baseline after compaction and image encoding;
scheduler, Harness, Session and submissions are 1.2.0's; pi-ai's auth is unchanged; Chord 1.3.0
broke its API again in a minor, with no stability statement). pi-durable 1.3.0 shipped proposal 7.
At 1.2.0 (2026-10-13): Chord solved proposal 9, the document cache brought a second case of
proposal 18, and proposal 2's kick became a queued write (empty `edits`).

Nothing is to be sent now.

## At each Pi pin bump
When the adapter's Pi pins move (`packages/pi-adapter/package.json`):
0. `bun install`, then `bun scripts/pi-providers.ts`: it rewrites the adapter's per-id provider
   subpaths (`@pikit/pi-adapter/providers/<id>`) and lazy API subpaths (`api/<name>`) from the new
   pi-ai, and their `package.json` exports (`scripts/pi-providers.test.ts` fails until it runs). For
   each provider or API it added, read its module in pi-ai: one that needs Node (an SDK loaded through
   a specifier no bundler follows, credentials from files) goes in `SERVER_ONLY_EXPORTS`
   (`packages/cli/src/registry/imports.ts`), and the script runs again.
1. `bun test packages/pi-adapter` (`pi-facts.test.ts` fails first when a fact pikit relies on
   changed), then the whole suite and `bun run test:workerd`.
2. For each proposal still open above, `gh search issues --repo earendil-works/pi "<its subject>"`
   and `gh issue view <n> -R earendil-works/pi --json state,stateReason` for every issue it cites:
   one opened, shipped or declined since changes its status here, and a shipped one deletes its
   workaround (MANIFESTO, principle 1).
3. Re-read the CHANGELOG of each pinned package for the proposals' subjects, and update the
   "Re-checked against" line above and the `Status:` line of each proposal file.
4. Validate gates G1 and G2 of [../chord-decision.md](../chord-decision.md) against the new Chord
   (all gates when one of its triggers holds), and add a row to its History.

---

## 1. Next due time of sleeping work
- **Problem.** Task sleeps (`runtime.sleep(until)`: model retry backoff, deferred-response polling,
  compaction retry, custom tasks) wait on an in-process `setTimeout`. A host that lives only during
  an event (a Durable Object, a function) is evicted while a task sleeps, and nothing wakes it: the
  run stalls until an unrelated event reopens the Harness.
- **Evidence.** `scheduler.ts` `#sleep` / `delay`; there is no API returning when work is next due.
- **pikit meanwhile.** `nextWakeAt(harness)` / `driveSlice` (`packages/pi-adapter/src/wakeups.ts`)
  derive the time from `harness.inspect()` and the private checkpoints of `pi.generation` and
  `pi.compaction`; the object's alarm is set from it. Custom task sleeps are invisible unless the task
  checkpoints `until`.
- **Ask.** `harness.nextDueAt()`, sleeps recorded durably (`wakeAt` on the task record), and an
  `onScheduled(at)` hook so hosts need no polling. Full text: [pi-durable-next-wake.md](pi-durable-next-wake.md).
- **Outcome: shipped** in pi-durable 1.4.0, not sent by pikit ([#10325](https://github.com/earendil-works/pi/issues/10325),
  [#10857](https://github.com/earendil-works/pi/issues/10857) and [#10535](https://github.com/earendil-works/pi/issues/10535)
  closed completed, 2026-10-30). Retry backoffs, deferred polls and compaction retries end their phase
  asleep (`runtime.sleepUntil`): the task holds no invocation, survives a restart, and `inspect()`
  reports it `sleeping` with its `until`. `Harness.wake()` says when the Session next needs a process,
  and with `HarnessOptions.onWake` the Harness keeps no timer for sleeps: the host's wakeup calls
  `resume()`. What went in pikit: `checkpointedDue` and `WakeOptions.dueAt` (`wakeups.ts` reads
  `sleeping.until`), `timed` in `runtime.ts` (`whenIdle` counts running and pending tasks;
  `onIdleWithPendingWork(inspection)` is `onIdleUntil(at)`, and with it the runtime passes `onWake`),
  and `DurableRuntime.suspend` (an open Harness no longer holds a Durable Object: runtime-pi's driver
  only asks for the wakeup). `wakeups.ts` reads the inspection, not `wake()`, because `wake()` counts
  the recovery pass of a fresh open as work, which no commit may end. `liveDueTimes` stays for the
  workerd lane; `pi-facts.test.ts` asserts the sleep ("a model retry sleeps").
- **History.** Someone else running pi-durable on Durable Objects opened
  [#10325](https://github.com/earendil-works/pi/issues/10325) ("let a host tell when a harness is
  only sleeping"); it was auto-closed, then reopened and assigned to a maintainer. Its shape,
  `inspect()` reporting a task as sleeping until a time, is option A of our file and enough for
  pikit. So pikit does not open its own issue nor push `nextDueAt()`, and does not comment there
  (owner's decision, 2026-10-07): it tracks the issue at each pin bump. A second report from someone
  else, [#10857](https://github.com/earendil-works/pi/issues/10857) (2026-10-12, "on a Durable Object,
  a sleeping task wakes only on the next request"), is open too: tracked the same way. There a
  maintainer pointed (2026-10-13) at an injected timer, as `now()` is; a PR doing it
  ([#11079](https://github.com/earendil-works/pi/pull/11079), `HarnessOptions.timer`) was closed
  unmerged (2026-10-17). [#10535](https://github.com/earendil-works/pi/issues/10535) (another user,
  open) asks for retry backoff as a `waiting` task with `notBefore`: our "sleeps recorded durably".
- **Deleted when it shipped** (kept as the record of what went). Each place below read pi-durable's
  private checkpoints:
  - `packages/pi-adapter/src/wakeups.ts`: `checkpointedDue` and the header's list of built-in waits;
    `nextWakeAtOf` reads the reported time instead. `WakeOptions.dueAt` goes too if custom task sleeps
    are reported (nothing in the registry uses it).
  - `packages/pi-adapter/src/runtime.ts`: `timed` and its `Checkpoint` type (the same rules, written a
    second time); `driven` asks whether the task is sleeping.
  - `packages/pi-adapter/src/testing/wakeups.ts`: `liveDueTimes` (reads `pi.live`), if no test still needs it.
  - Tests that pin the checkpoint shapes: `wakeups.test.ts` (`nextWakeAtOf: the rules over an
    inspection`, the `dueAt` case) and `pi-facts.test.ts` ("a model retry waits in-process"), which
    becomes a fact of the new API. The workerd lane (`durable-wakeups.workerd.ts`) stays: it proves
    the alarm still comes.
  - This entry, `pi-durable-next-wake.md`, and the line in `features/kit-follow-ups.md` if any.

## 2. Queued inputs stuck after a failed run
- **Problem.** Follow-ups queued while a run goes are placed only when it answers. If it ends
  unanswered (`model_error`, `faulted`, `orphaned`), they stay in the inbox until someone submits
  again; nothing reports the conversation as stuck.
- **Evidence.** pi-durable's README says so; `pi-facts.test.ts`, "a run that fails leaves follow-ups
  in the inbox".
- **Outcome: shipped** in pi-durable 1.4.0, not sent by pikit: `settings.afterFailedRun`
  (`keep`, the default; `continue`; `withdraw`) for a run that fails with `model_error`, `no_model`,
  and since 1.5.0 `interrupted`, `restart_limit`, `nothing_to_answer` and `turn_limit`. With
  `continue` the commit that ends the run places what is queued, so no crash can come between. The
  runtime sets it (its own, like the queue modes) and its `reconcileInbox`, the `pikit.inbox-kick`
  write, is gone. Left by design: a run
  whose task faults (a bug) or is orphaned (its code gone) keeps its inbox until the next message, or
  until runtime-pi abandons the messages (`abandonPendingAfterHours`). `pi-facts.test.ts` asserts
  the setting.
- **Before.** The runtime's `reconcileInbox` submitted an invisible `pikit.inbox-kick` write
  after a failure and after opening the Harness.
- **Ask.** Place queued follow-ups after a failure (`afterFailure: "continue" | "hold"`), do the same
  on `resume()`, optionally `conversation.drain()`. Full text:
  [pi-durable-inbox-after-failure.md](pi-durable-inbox-after-failure.md).

## 3. Caller context values reach tools
- **Problem.** pikit passes invocation-scoped values in its `Context` (the tenant a message belongs
  to, a trace id, the operator who sent a command). On pi-durable, the run is a set of durable tasks
  the scheduler starts with its own invocation context: the `Context` given to `submit()` carries
  cancellation for that call only, and its values never reach the generation, hooks or tools. They
  still reach pikit's own events (emitted by the adapter around the run).
- **Why it matters.** Multi-tenant isolation needs every tool call to know its tenant (which
  workspace, which secrets, which quota) without trusting the model; tracing needs one trace id
  across a run. After a restart the original caller is gone, so the values must be durable, not
  in-memory.
- **Evidence.** The durable runtime's README (`packages/pi-adapter/src/README.md`, "a
  dispatching caller's values no longer reach tools"): a tool's context is built from the Harness's
  context plus the conversation. `runtime.test.ts` ("contexts") dispatches with a `tenant` value
  and checks what the tool sees; a test asserting the tenant's absence should pin it before this is
  sent.
- **pikit meanwhile.** None general. A value that belongs to the whole conversation can live in a
  conversation document (as `agent.state` does) and tools read it through their `api`; per-message
  values (trace id) are lost.
- **Ask.** Durable submission attributes: `submit({ type: "input", content, requestId, attributes })`
  where `attributes` is a small JSON object stored with the submission, exposed to the run's tasks,
  hooks and tools (`api.attributes`, the union or the latest of the inputs a run places), and kept
  across restarts. Optionally `HarnessOptions.contextFor(invocation)` so a host can turn attributes
  back into its own context values.
- **Partly solved in 1.2.0** ([#10407](https://github.com/earendil-works/pi/issues/10407)): an input
  takes `entry: { kind, data }` (`InputEntry`), placed with the input in its commit and carried by a
  queued input. pikit places every request's id and sender there (kind `pikit.input`) and reads them
  back for `RUN_REQUESTS` and `agent.observe`'s transcript entries. Still open: hooks and sections read only documents, not entries, so the runtime
  reads the run's input entries for them; and values that are not a message's (a trace id) still have
  no place.
- **Partly solved in 1.4.0** too: `HarnessOptions.telemetry` stores opaque trace carriers on
  submissions and tasks, so a queued input and a reopened task keep their trace. pikit does not use it
  yet (extension-tracing builds its own spans).
- **Compatibility.** Additive.

## 4. Several writers per storage
- **Problem.** pi-durable assumes one process owns a storage. `SqliteStorage` keeps the next id and
  sequence in memory (`storage/sqlite/storage.ts`: `durable_metadata.next_id`, read at open and
  written back), and there is no cross-process locking. Two processes on one database corrupt ids
  and race tasks.
- **Why it matters.** A shared database (Postgres, a networked SQLite) gives backups and management,
  but not replicas sharing conversations; on servers, horizontal scaling needs each conversation
  owned by one process at a time. Cloudflare avoids it by giving each chat its own Durable Object.
- **Upstream.** A narrower ask from someone else, a storage error meaning "this process no longer
  owns the session" ([#10534](https://github.com/earendil-works/pi/issues/10534)), was auto-closed
  `not planned`. pi-durable 1.2.0 fails the whole Harness on any storage error (its README, Errors),
  which a fencing storage could use, but ids are still minted in memory. 1.5.0 adds
  `HarnessOptions.readOnly`, a viewer of a Session another process drives: still one writer.
  [#12507](https://github.com/earendil-works/pi/issues/12507) (open) asks for Postgres behind
  Chord's store for `StoreStorage`, not for several writers sharing a Session.
- **pikit meanwhile.** One process per storage: one replica on a server, one object per chat on
  Cloudflare. [Replicas](../../features/replicas.md) and [Postgres](../../features/storage-postgres.md)
  record the limit.
- **Ask.** (a) Ids and sequences minted atomically by the storage when a `multiWriter` option is set
  (e.g. `UPDATE … RETURNING`), (b) a lease per ownership scope with a fencing token every commit
  checks, and (c) together with proposal 5 (`scheduling: "explicit"`), a process schedules only the
  conversations it leases. The conformance suite gains a two-writer case.
- **Compatibility.** Additive behind an option; single-writer stays the fast default.

## 5. Per-conversation scheduling scope
- **Problem.** `resume()` and every progress call enable scheduling for the whole Session, so the
  first message after a reopen resumes every conversation's leftover work at once.
- **pikit meanwhile.** Accepted: on Cloudflare one conversation per storage; on a server, a burst
  after restart.
- **Ask.** `scheduling: "all" | "explicit"`, `resume({ conversations })`, `suspend(scope)`, optional
  `maxConcurrentRuns`. Full text: [pi-durable-scheduling-scope.md](pi-durable-scheduling-scope.md).

## 6. Provider session id
- **Problem.** pi-durable 1.0.0 never set pi-ai's `sessionId` stream option, so providers that key
  prompt caching or affinity on it (OpenAI/Azure Responses, Anthropic, Codex) got no key per
  conversation.
- **pikit meanwhile.** None possible (settings are harness-wide).
- **Ask.** Default to the conversation id; settable per conversation through `configure()`.
- **Outcome: shipped.** Not sent by pikit: a maintainer filed and fixed it as
  [#10424](https://github.com/earendil-works/pi/issues/10424), in pi-durable 1.0.2. Each conversation
  persists a UUIDv7 in its `pi.provider` document, kept across turns, reopen, reset and compaction (a
  fork gets its own), and every generation and compaction request sends it. No per-conversation
  override; pikit needs none. `pi-facts.test.ts` asserts it; the proposal file is deleted.

## 7. Table prefix for `SqliteStorage`
- **Problem.** Fixed generic table names (`conversations`, `entries`, `tasks`, `submissions`,
  `documents`, …); one database holds one Session.
- **Ask.** `SqliteStorage.open(db, { tablePrefix })`. Full text:
  [pi-durable-table-prefix.md](pi-durable-table-prefix.md).
- **Outcome: shipped.** Not sent by pikit: pi-durable 1.3.0 added `SqliteStorage.open(db, { prefix })`
  ([#10937](https://github.com/earendil-works/pi/pull/10937)), on every table and index, a SQLite
  identifier not starting `sqlite_`, existing data not migrated. pikit opens it with `runtime_pi_`
  (`DURABLE_TABLE_PREFIX`, `packages/pi-adapter/src/sql.ts`); the exception to `storage.sql`'s prefix
  rule is gone.

## 8. Chord: foreign parent's `abortSignal`
- **Problem.** Chord's `withContextValue` reads cancellation through a private key
  (`context/index.ts`), so deriving from a context of another implementation (pikit's `Context`,
  same shape on purpose) drops its `abortSignal`.
- **pikit meanwhile.** `toChord` in `packages/pi-adapter/src/context.ts` re-attaches it, and stays.
- **Ask.** `abortSignal` returns its own value when it holds the abort key, `parent.abortSignal`
  otherwise. A few lines and a test.
- **Outcome.** Sent as [#10189](https://github.com/earendil-works/pi/issues/10189) (2026-09-29),
  closed `not planned` with the `no-action` label and no reply: a `Context` Chord did not create is
  not something they support. Not to be sent again; the bridge is pikit's to keep.

## 9. Chord: `esbuild` only for the bundler
- **Problem.** `esbuild` is a hard dependency of `@earendil-works/chord`, though only the `./bundler`
  subpath imports it; every pi-durable install pulls it (a nested copy next to pikit's own).
- **Ask.** An optional peer dependency, or the bundler in its own package.
- **Outcome: declined.** Asked by someone else as
  [#9225](https://github.com/earendil-works/pi/issues/9225) (2026-09-06), auto-closed `not planned`
  with `no-action` and never reopened. Not to be sent again.
- **Solved anyway** in Chord 1.2.0: its new host runtime depends on `typebox`, and the bundler and
  `esbuild` are gone.

## 10. Chord: a stability statement
- **Problem.** Chord reached 1.0 by lockstep versioning with Pi, while its `PLANNING.md` at the time
  said it was not a stable public contract yet (0.87 → 1.0 changed 49 files, +10k/−5k lines). Libraries cannot tell
  what they may build on. 1.2.0 replaced its facet and service runtime outright (a typed host runtime;
  `defineService` and the remote services removed), keeping only `./context`, `./delta` and the
  replicated-state names, which are what pikit uses. 1.3.0, a minor, broke the host runtime again
  (17 breaking changes: typed principals, async `get`), none in what pikit uses.
- **Ask.** Say which entry points follow semver (at least `@earendil-works/chord/context` and the
  root service API), and mark the rest experimental. With it, pikit could reconsider building
  parts of `@pikit/core` on Chord (`features/kit-follow-ups.md`, "Chord").

## 11. pi-mcp: `StreamableHttpTransport` on Workers
- **Problem.** It stores `options.fetch ?? globalThis.fetch` and calls `this.fetch(...)`, which
  Workers reject ("Illegal invocation"), and its SSE parser uses `Buffer.byteLength`, which needs
  `nodejs_compat` ([mcp](../../features/completed/mcp.md), "On Cloudflare").
- **Ask.** Call `fetch` unbound-safe (`(...a) => f(...a)`), measure with `TextEncoder`.
- **Outcome: shipped.** Sent as [#10188](https://github.com/earendil-works/pi/issues/10188)
  (2026-09-29); a maintainer confirmed it in workerd and fixed it on main the next day
  (`7ef68d4f2`, in pi-mcp 1.0), with a regression test. `Buffer.byteLength` stays, but current
  compatibility dates expose `Buffer`. pikit's `fetch` wrapper is removed; `mcpHttpTransport` keeps
  only its own setting (the GET stream stays closed).

## 12. pi-ai: a default for `select` login prompts
- **Problem.** In 1.0 Anthropic's OAuth login first asks a `select` (browser or copy-code). An
  `AuthInteraction` that answered every prompt with typed text (pikit's CLI, scripts) fails with
  "Unknown Anthropic login method".
- **pikit meanwhile.** `loginInteraction` answers `select`; `pikit configure --login-method
  browser|code`.
- **Ask (minor).** A documented default option for `select` prompts (or a `prompt.default` field),
  so non-interactive callers keep working across new choices. A note rather than a request.

## 13. Settlement order and run identity on submissions
- **Problem.** A host that delivers answers outside the process (a chat channel) must know, durably
  and exactly, which runs ended and in what order, to deliver each once, even if it crashed right
  after pi-durable settled them. A terminal `SubmissionRecord` carries neither when it was settled
  nor which run settled it: `SubmissionRecordBase` is `{ id, conversationId, requestId?, trace?, notify? }`;
  `notify` signals a task in the settling commit but provides no scan cursor or run id. `done`
  adds `entry` and `answer`, `unanswered` adds `entry?`, `reason`, `detail`. `scanSubmissions` filters
  by conversation and status and pages by submission id, not by settlement.
- **Consequences.** Live, a host groups inputs by the commit that settles them
  (`observeCommits`), which is exact. After a crash between that commit and the host's own record,
  it must rebuild:
  - `done` inputs are grouped exactly by their shared `answer`, and ordered by the answer entry's
    `commitSeq` (an extra read per run);
  - `unanswered` inputs are grouped by the `commitSeq` of their input entries (one read each);
  - a cross-conversation "answers in the order they ended" feed needs a second store the host keeps
    and reconciles.
- **pikit meanwhile, and why this is not sent.** pi-durable is the source of truth for state; pikit
  keeps only a derived answers index in `storage.sql`, idempotent by run key (the answer entry id,
  or the first input of an unanswered run), bounded by `pikit.admissions`, and rebuilt by one
  per-conversation reconciliation used at start, on recover and on redelivery. Grouping is exact
  without any new field: a run's inputs are placed by one boundary in one commit (`applyBoundary`,
  `inbox.ts`) and settled together (`endRun`, `live.ts`), so they share their input entries'
  `commitSeq` (`Storage.entry`), pinned by pikit's pi-facts test. Steers, which join a run in a
  later commit, are pikit's own submissions and are marked at admission. What is left of this
  proposal is convenience (one read less per run, a cross-conversation feed); not worth a request
  under Pi's contribution rules.
- **Ask** (additive; any one helps, (a)+(b) remove the workaround entirely):
  - (a) **`settledSeq`** on terminal submissions: the commit sequence that made them terminal (the
    storage knows it when it writes the record).
  - (b) **`runId`** (or `placedBy`: the generation task that placed the input) on `placed`, `done`
    and `unanswered` inputs, so inputs taken by one run are identified as one.
  - (c) **`scanSubmissions({ settledAfter: Seq, status: ["done", "unanswered"] })`** ordered by
    `settledSeq` across conversations, with a `Seq` cursor: the host's feed becomes a read of
    pi-durable's own storage.
  - Alternative shape they may prefer: a host hook that runs **inside the commit that settles a run**
    (e.g. `HarnessOptions.onRunSettled(tx, inputs, outcome)`), so a host appends its own outbox row
    atomically.
- **If it is ever raised:** on Discord or in an RFC, not as an issue: it is an API request, which
  Pi's issue tracker does not favour (see below), and pikit no longer needs it.

## 14. pi-ai: provider SDKs as hard dependencies
- **Problem.** `@earendil-works/pi-ai` lists every provider's SDK (Anthropic, OpenAI, Google,
  Mistral, Bedrock…) in `dependencies`, so every project installs all of them, whichever provider it
  uses (against MANIFESTO principle 5 for the install, not for what is loaded: providers are lazy).
- **Outcome: declined; no new proposal.** Asked as
  [#2297](https://github.com/earendil-works/pi/issues/2297): its PR landed only the lazy imports,
  the SDKs stayed in `dependencies`, and the issue was closed as completed. The follow-up asking for
  optional peer dependencies, [#5053](https://github.com/earendil-works/pi/issues/5053), was closed
  `not planned` with `no-action`. pikit accepts the install size.

## 15. `abortSubmission` with a reason
- **Problem.** `Harness.abortSubmission(id, context, conversationId?)` settles one queued input
  `unanswered` with reason `aborted` and no detail, in its own commit. pikit gives up on messages
  nothing can answer (an agent removed, a conversation that cannot open, a message waiting too long)
  and must say why, for several inputs at once, as one settlement.
- **pikit meanwhile.** `abandon` (`abandonQueued`, `packages/pi-adapter/src/runtime.ts:703-728`)
  repeats `abortSubmission` in one `harness.commit`: it settles each queued input with reason
  `abandoned` and its own detail, and removes it from `pi.inbox` (`InboxDoc`) itself, so it relies
  on pi-durable's inbox document. Covered by `recovery.test.ts` ("abandon settles the queued
  requests unanswered…"); it stays a single commit.
- **Related.** [#12385](https://github.com/earendil-works/pi/issues/12385) (open) asks to abort
  a run only if it is still current and report withdrawn inputs, not to settle selected inputs with a reason.
- **Ask (minor).** `abortSubmission(ids, context, { reason, detail })`: several ids, one commit, the
  host's reason and detail. Additive. Low priority: pikit's version works and is tested.

## 16. No time on a submission
- **Problem.** A `SubmissionRecord` carries no time: neither when it was admitted nor when it
  settled. A host that gives up on messages waiting too long, or shows how long a conversation
  waits, cannot read it from pi-durable.
- **pikit meanwhile.** The runtime keeps each pending request's admission time in its own
  `pikit.admissions` document (`AdmissionsDoc`, `packages/pi-adapter/src/submissions.ts`), written in
  the commit before the submission; `agent.submissions`' `pending` reports it as
  `oldestAdmittedAt`.
- **Ask (minor).** `admittedAt` (and `settledAt`) on `SubmissionRecord`, from the Harness clock
  (`HarnessOptions.now`). Additive. Low priority: pikit's document needs it for other reasons too
  (it bounds reconciliation).

## 17. Conversations newest first
- **Problem.** `Storage.scanConversations(query, limit, cursor)` pages in id order, oldest first,
  with no other order. An operator's list (the dashboard, SPEC §5) wants the latest conversations
  first: a server with thousands of them puts those on the last page.
- **Meanwhile.** `agent.observe` lists in creation order (its contract says so); the conversation
  directory (`conversations.directory`, conversations-directory) keeps one of its own, by last activity,
  in `storage.sql`, filled from `agent.observe` at start and updated on every dispatch and run: for
  the order, a second record pi-durable could make unnecessary (it also holds titles and states).
- **Ask.** A descending scan (`order: "desc"` on `ConversationQuery`), or a scan by last activity.
- **Outcome: partly shipped.** Not sent by pikit: pi-durable 1.1.0 added `order: "descending"` to
  conversation, entry, task and submission scans ([#10546](https://github.com/earendil-works/pi/issues/10546)).
  That is newest first by creation; the dashboard lists by last activity, so the directory's index stays.
  `agent.observe` could page newest first with it, if its contract ever asks.

## 18. Idle-context timer on workerd
- **Outcome: shipped** in pi-durable 1.4.0, not sent by pikit: "In Cloudflare Workers with
  `nodejs_compat`, the timers that evict idle documents and contexts [...] are now declined in
  Workers, and memory is freed at later commits." `WORKERS_SETTINGS` is removed from `runtime.ts`;
  the workerd lane's eviction tests (`runtime-pi.workerd.ts`, `runtime-answers.workerd.ts`,
  `direct-delivery.workerd.ts`) pass without it.
- **Problem.** pi-durable 1.1.0 kept an idle conversation's context in memory for
  `settings.contextRetentionMs` (ten minutes) and drops it from a `setTimeout` it unreferences. Where
  timers cannot be unreferenced it keeps none, and it tells by `typeof timer.unref !== "function"`.
  workerd with `nodejs_compat` (compatibility date 2026-09-01, pikit's) returns Node timers whose
  `unref` exists and does nothing, so the timer stays: it keeps a Durable Object alive about ten
  minutes after each run, and `evictDurableObject` waits for it.
- **Evidence.** `harness/scheduler.js`, `#scheduleExpiry`. In the workerd lane, `setTimeout` returns
  an object with an `unref` function; on 1.1.0 without the workaround, `direct-delivery.workerd.ts`
  and `runtime-answers.workerd.ts` time out at their eviction (they pass on 1.0.3).
- **Again in 1.2.0.** The Session's document cache keeps an unobserved document for
  `documentRetentionMs` (ten minutes) behind a timer of the same kind, with the same test: without a
  workaround, the same two workerd tests and two of `runtime-pi.workerd.ts` time out at eviction.
- **pikit meanwhile.** The adapter sets `contextRetentionMs: 0` and `documentRetentionMs: 0` on
  Workers (`WORKERS_SETTINGS`, `packages/pi-adapter/src/runtime.ts`): the context is dropped once the
  conversation is idle, and a document right after use. A host's own `settings` still override them.
- **Ask.** Tell Workers apart without `unref` (for example `navigator.userAgent ===
  "Cloudflare-Workers"`), or never keep a retention timer and check expiry at task changes only, as
  pi-durable already does where it keeps none.
- **Shipped in pi-durable 1.4.0** (not sent by pikit): in Workers with `nodejs_compat` the timers
  that evict idle documents and contexts are declined, and memory is freed at later commits.
  `WORKERS_SETTINGS` is gone from `runtime.ts`; the workerd lane, which still evicts after each run,
  proves it.

## 19. pi-ai: OAuth refresh and `toAuth` in a bundle
- **Problem.** A stored OAuth credential reaches its provider's flow (`toAuth` at every request,
  `refresh` before expiry) through `lazyOAuth`'s loader, an `import()` of a variable specifier that
  first reads `import.meta.url.endsWith(…)`. In a Worker bundle `import.meta.url` is undefined (a
  `TypeError`), and the module is not in the bundle anyway: a subscription cannot be used there.
- **pikit meanwhile.** `bundleOAuthFlows()` (`packages/pi-adapter/src/oauth-flows.ts`) calls pi-ai's
  `registerBunOAuthFlows()`, made for Bun binaries: every flow in the bundle. credentials-do calls
  it; `oauth-flows.test.ts` proves it in a wrangler bundle on workerd.
- **Ask.** Keep only `login` lazy (refresh and `toAuth` are a `fetch`), or one flow per subpath with
  a per-provider registration; at least `import.meta.url?.`. Full text:
  [pi-ai-oauth-static-load.md](pi-ai-oauth-static-load.md).
- **If sent:** the `import.meta.url` crash is a concrete one-line bug; the rest is a design request,
  for Discord first.

## 20. Request size and images
- **Problem.** By default pi-durable sends every image in the active context with each model request.
  pi-ai's catalog declares `inputLimits.maxRequestBytes` (32 MiB for Anthropic) and `images.maxPerRequest`
  (100 / 600), but [Pi does not rewrite or reject history based on them](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/models.md#L102).
  Compaction [estimates an image at 4,800 characters](https://github.com/earendil-works/pi/blob/v1.10.0/packages/ai/src/utils/estimate.ts#L15-L16)
  (~1,372 tokens at 3.5 characters per token) whatever its bytes, so on a 1M-token model it waits for
  ~950k tokens while the bytes grow.
- **Evidence.** A pikit project on Cloudflare (128 MB per Durable Object): a designer's thread read 178 rendered
  frames (25 MB of base64); each request was 27 MB with 883k input tokens, and building it ran the object out
  of memory on every turn ("the host stopped while the model was answering, on attempt 4"). Pi
  [#10162](https://github.com/earendil-works/pi/issues/10162) ("Too many images in request: 31 > 30") and Codex
  [#30441](https://github.com/openai/codex/issues/30441) are the same blind spot.
- **pikit meanwhile.** `packages/pi-adapter/src/images.ts`: a `beforeRequest` hook every conversation selects
  last bounds the images of each request (8 MiB down to 4 MiB, 100 down to 80, oldest first, in steps that keep
  the prompt cache; each image left out a text in place naming the file), as Claude Code and OpenCode do.
  `compaction.ts`: `maxContextTokens` derives `compaction.modelOverrides` so a large-window model compacts
  earlier.
- **Upstream.** pi-durable 1.8.0's `pi-images` processor reduces the memory needed to resize one image,
  not the total sent. [#12946](https://github.com/earendil-works/pi/issues/12946) asks for a byte budget
  and reports that even a `ContextEdit` leaves the original images in the [context range](https://github.com/earendil-works/pi/blob/v1.10.0/packages/durable/src/harness/context.ts#L199-L210).
  It was auto-closed `not planned` on 2026-12-09 (`untriaged`); #10162 remains open.
  pi-ai recognizes HTTP 413 and, since 1.8.0, OpenCode Go's HTTP 400 `decoded body exceeds ... bytes`
  ([#12625](https://github.com/earendil-works/pi/issues/12625), completed). pi-durable can then
  [compact once and retry](https://github.com/earendil-works/pi/blob/v1.10.0/packages/durable/src/harness/generation.ts#L872-L889)
  if compaction is enabled and there is a cut. That cannot prevent running out of memory building the request.
- **Ask.** (1) Enforce the model's `inputLimits` when building a request: cut the oldest images (or the request)
  to `maxRequestBytes` and `images.maxPerRequest`, with hysteresis, and compact-and-retry on a
  too-many-images error instead of failing for good. (2) Count image bytes in compaction's estimate (bytes / 4,
  or a threshold of stored image bytes), so a thread of images compacts. With both, pikit's hook and override
  go.
- **If sent:** a design request: Discord first, citing #10162.

---

## How to send

Pi's [CONTRIBUTING.md](https://github.com/earendil-works/pi/blob/main/CONTRIBUTING.md) is strict, and
its penalty is a permanent block. What our two issues taught (2026-09-29):

| Issue | Kind | Result |
|---|---|---|
| [#10188](https://github.com/earendil-works/pi/issues/10188) pi-mcp on Workers | A concrete crash, a short repro, a one-line fix | reopened and fixed by a maintainer the next day |
| [#10189](https://github.com/earendil-works/pi/issues/10189) Chord foreign context | "make your design accept my integration" | closed `not planned`, `no-action`, no reply |

Rules for pikit:

- **Only concrete bugs, with a repro, as issues.** One at a time; the next only after the previous
  got an answer. Use their issue template; it must fit on one screen; say why it matters and
  whether we would implement it.
- **Written in the owner's own voice.** If an LLM helped, add a clearly labelled AI-disclosure
  comment (as on #10188/#10189).
- **API or design requests** (proposals 3, 4, 5, 10, 12, 13, 15, 16) **go to Discord first**, or
  to an RFC (`rfc.earendil.com`) when large. Pi's core is minimal by policy: "if it does not belong in
  core, it should be an extension".
- **Never in volume, never automated.** Ignoring the guide twice, or many agent-written issues, gets
  the account blocked permanently.
- New contributors' issues are auto-closed and reopened by maintainers when worthwhile; a reply
  `lgtmi` from a maintainer keeps future issues open, `lgtm` also allows PRs. We have neither yet.
- Avoid Friday to Sunday: issues then may be missed.

Next candidate, if any: proposal 19's `import.meta.url` crash, a concrete one-line bug, when the
owner decides.

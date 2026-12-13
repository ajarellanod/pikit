# runtime-pi

The agent runtime: Pi runs your agents (`@earendil-works/pi-durable` 1.0), and this component plugs
it into the app.

- **Provides:** `agent.runtime`, `agent.conversations` (where `conversations.registry` creates the
  conversation of a new key, or of a reset), and `agent.submissions` (what became of each message,
  and the `answers` feed channels deliver from: "Nothing admitted goes unanswered" below), and
  `agent.observe` (what an operator sees, read-only from pi-durable's records: conversations, a
  transcript whose message entries name their request and its sender, live events, usage;
  `createObserver` in the adapter's `observe.ts`). Also
  `model.complete` (a text from one of the models the agents run on, once: admin-api titles
  conversations with it) and slash commands (`agent.command`): the operator's `compact` ("/compact"
  below) and the chat's users' `stop`, `status`, `tasks` and `cancel` ("Team commands" below).
- **Requires:** `storage.sqlite` (not just portable `storage.sql`): pi-durable keeps every conversation there (its transcript, its state,
  its runs and the messages it holds). On a server that is `storage-sqlite`, in a Cloudflare object
  `storage-do`. Its tables are pi-durable's, prefixed like its own (`runtime_pi_conversations`,
  `runtime_pi_entries`, `runtime_pi_tasks`, `runtime_pi_submissions`…): one runtime per database;
  and the answers log, `runtime_pi_answers`.
- **Uses:**
  - `agent.definition`: the agents, one per name;
  - `model.provider`: the providers the agents name as `provider/modelId`;
  - `agent.tool`: the installed tools (`tool-read`, `tool-bash`…) the agents name in `tools`;
  - `agent.extension`: the installed agent extensions the agents name in `extensions` ("Agent
    extensions" below);
  - `agent.skill`: the project's skills (its catalog) the agents name in `skills` ("Skills" below);
  - `execution` and `workspace`, if installed: where tools work. Each tool call gets its
    conversation's workspace when a `workspace` provider is installed (`workspace-local`: a directory
    per chat and agent), otherwise `execution`;
  - `model.credentials`, if installed: where the providers' credentials live (API keys, OAuth tokens).
    pi-ai refreshes OAuth tokens and writes them back there. Without it, providers read only their
    environment variables (`ANTHROPIC_API_KEY`);
  - `secrets`, if installed: where those variables are read first, then the environment. On
    Cloudflare, `secrets-workers` reads them from the Worker's secrets, with no `process.env`;
  - `wakeups`, if installed: runs are driven inside wakeups, in slices, instead of by promises left
    running, which is what a Durable Object needs ("Cloudflare" below). Without it, nothing changes;
  - `settings`, if installed (`settings-store`): the agents' live overrides, an operator's system
    prompt, model, thinking level, tools and skills per agent, set from the dashboard ("Live overrides" below). Without it,
    every agent is its definition;
  - `agent.directory`, if installed (`agents-live`): agents that are data, an operator's, for a name
    no `agent.definition` has ("Live agents" below).

  It refuses to start without an agent, with two stewards (`steward: true`: a project has one, SPEC
  §6), when an agent names a model no provider has, when an agent
  names a tool or an extension no component provides (`pikit doctor` names the registry component that
  provides a missing tool), when an agent names `read`, `write`, `edit` or `bash` and neither
  `execution` nor `workspace` is installed (the tools that work on files and commands:
  `ENVIRONMENT_TOOLS` in `index.ts`), and when an agent's provider has no credentials at all. That
  last check makes no network call and refreshes nothing: it only asks whether a credential is stored
  or an environment variable set. With `model.credentials` installed it only warns: a login can be
  stored while the app runs (credentials-do's upload on Cloudflare reaches an object running this
  App, so a refused start would leave no way in), and the agent's runs fail until one is. Start then
  awaits no call to the store (on Cloudflare, another object): it asks for the store's `list()` once,
  without waiting, and the first admission checks the agents against that list (a credential listed,
  else the provider's variables), warning once; a list that cannot be read fails that admission, as
  it failed the start before, and the next admission lists again.
- **Target:** `server` and `durable`. On Cloudflare it goes in the conversation object's App, with
  `actors-do` for `wakeups` ("Cloudflare" below).
- **Installs to:** `src/pikit/runtime-pi/`, and its Settings section to
  `src/dashboard/src/settings/runtime-pi/` when the project has a dashboard.
- **npm dependencies:** `@pikit/pi-adapter`, pinned with Pi.

## What it does

A message goes in with `dispatch`. Once the message is durable in pi-durable, `dispatch` resolves
with its admission:
- `started`: the conversation was idle and a run began;
- `queued`: a run is going. The message waits in the conversation's inbox, and every message queued
  while that run goes is taken together by the **next run**, which starts once the run in progress
  ends: its `agent.started` names the first of them, and its one answer (`agent.settled`) lists them
  all in `requestIds`, so a channel that replies per message replies to each. A **steer**
  (`dispatch({ ..., whenBusy: "steer" })`, a person correcting course; no channel sends one yet, and
  the dashboard never does: an operator's message is a follow-up, SPEC §5) joins the run
  in progress instead, after its current tool round, and that run's answer lists it in `requestIds`;
  if the run answers before another tool round, the steer gets the next run. A steer to an idle
  conversation starts a run, as any message does;
- `duplicate`: the conversation already has this request (pi-durable deduplicates by request id, for
  as long as it keeps the conversation). Nothing runs.

`abort()` stops the active run. Any message queued behind it is withdrawn and stays a duplicate.

**After a failed run.** A message queued behind a run that fails (a model error, a model no provider
has, the process stopping while the model answered, the restart limit below) gets the next run:
pi-durable starts it in the very commit that ends the failed one (`afterFailedRun: "continue"`, which
the runtime sets and `settings` cannot change). A run that faulted (a bug) or was orphaned (its task's
code is gone) keeps them until the next message, or until they are abandoned (below).

**Crash loops.** A task a crash or an eviction cut off 5 times in a row without moving on (pi-durable's
`restartLimit`, set through `settings`) ends instead of running again: its run fails with code
`restart_limit`. A model request in flight when the process died is not sent again: it is a failed
attempt, retried after its backoff, and with no retry left the run fails with code `interrupted`.

**Upgrading from Pi 1.6.** Back up the database before deploying. At first open pi-durable 1.10.0
migrates `runtime_pi_*` to SQLite schema v3 (introduced in 1.8.0). Indexed strings are plain text,
not JSON literals. A NUL or lone surrogate in one refuses the migration without changing the database.
Pi 1.6 cannot open v3: rolling back requires restoring the backup, not just the old code.

Each agent names its model as `provider/modelId`, so different agents can use different providers.
Install one `model.provider` component per provider.

pi-durable runs every conversation of the storage in one scheduler, opened at the first message (or
at start, with `wakeups`). Stopping the app leaves unfinished runs pending in the storage, and the
next process resumes them.

A conversation key points to a pi-durable conversation id (`ConversationRef.conversationId`).

**Images** a message carries (`AgentRequest.images`: a channel's `InboundMessage.images`, the
dashboard's attachments) go to the model after its text, and stay in the transcript.

**Parts.** A tool gives its run's answer a part (a question to draw as buttons, a kind its component
declares on `AppMessageParts`) by returning `withParts(result, parts)` (`@pikit/pi-adapter/tools`):
the run's result (`AgentResult.parts`, and the `answers` log) carries every successful tool result's
parts, in order, and the channels deliver them with the answer, drawn or folded into its text. A tool
that also ends the run (`control: { terminate: true }`) gives an answer of parts and no text.

**The answer as it is written.** While a run goes, `agent.partial` (`{ conversation, requestId, text }`)
carries the text so far of the response the model is writing, read from pi-durable's live state as
its memory adopts it (pi-durable stores the partial answer only about once a second,
`progress.persistWithinMs`, so the stored commits would show it late), at most once per
`partialEveryMs` per conversation (config, default 1000: once a second; `0` at each of pi-durable's
commits of the partial answer), and never after the run's end: what a channel's preview (a
"Thinking…" placeholder edited as it grows) reads. A notice: one lost costs nothing.

## Nothing admitted goes unanswered

pi-durable keeps every message it admitted and how it ended; `agent.submissions` reads them
(`@pikit/pi-adapter`'s README, "Submissions"):
- `dispatch` resolves once pi-durable holds the message, so a channel tells its platform "received"
  only then; `get` says where one message is (HTTP's `GET`), `pending` which conversations hold
  messages a run has not ended yet;
- every run's end is appended to the `answers` log, once, before its `agent.settled` /
  `agent.failed`; a message `abort()` withdrew is logged aborted, unannounced. Channels deliver from
  that feed with a cursor of their own, so an answer that ends while they are stopped (a deploy) is
  delivered when they start again. A run's end stays in the log `keepSettledDays`; `get` then reads it
  from pi-durable:

```json
"runtime-pi": { "keepSettledDays": 7, "abandonPendingAfterHours": 72, "partialEveryMs": 1000 }
```

- a run that ended while its log was never written (a crash between the two) is logged and announced
  by the next reconciliation of its conversation: at start, when one of its messages is delivered
  again, or when the conversation is resumed. A batch answered together is logged as one run, never
  split;
- **at start**, opening pi-durable resumes every run the last process left open and gives a run to
  every message waiting in an inbox, all at once (nothing bounds how many run together). Then, in the
  background, each conversation holding a message nobody answered is recovered (`recover`, four calls
  in flight, `RESUME_AT_ONCE` in `resume.ts`): an unlogged run's end is logged and announced, a
  conversation whose agent is gone or that is missing has its messages abandoned, and the call waits
  until its messages are settled. Start does not wait for them; stop cancels what has not started.
  Progress and failures are logged. With `wakeups`, start asks for a wakeup instead, and its
  handler resumes them ("Cloudflare" below).
- a message nothing can answer is **abandoned**: settled unanswered in pi-durable (reason
  `abandoned`), logged and announced as `agent.failed` (code `abandoned`), so its channel asks the
  user to send it again, instead of being retried at every start. At once when the conversation's
  agent is no longer defined (`agent_removed`); and when resuming its conversation fails and its
  oldest pending message is older than `abandonPendingAfterHours`. Only messages still queued are
  abandoned: a run that took one settles it.
- a **storage error** (the database unreachable, a failed write) closes pi-durable for good: the call
  that hit it fails, and what was going stays pending in the storage, as after a crash. runtime-pi
  opens pi-durable again without waiting for a message: on a server from a timer, with `wakeups` by
  asking for one ("Cloudflare" below). It waits 1 s, doubled for each error in a row up to 5
  minutes (`reopen.ts`); an open that works does not start the waits over (a storage that opens and
  fails again at once would be opened every second), 10 minutes without an error do. On a server an
  open that fails counts as one more error; with `wakeups` the handler rejects and the wakeups
  provider runs it again. What it opens resumes as at start. A message that arrives first opens it at
  once.

## Cloudflare: runs driven by wakeups, in slices

A Durable Object keeps running only while an event is in progress (a request, an RPC, an alarm). A
promise left running after its event is killed when the object is evicted, 70 to 140 s after it went
idle, and waiting on an outbound `fetch` (a model call) does not keep it alive: measured, a 180 s run
was lost. So on Cloudflare (SPEC §4.1, C4) a run is driven inside an event: install a `wakeups`
provider (`actors-do`: the object's alarm, multiplexed), and runtime-pi does the rest.

In an object's App (`WORKERS_HOST` has an `object`), the object is one chat: its first conversation is
pi-durable's root (later ones, after a reset, are ownerless), and pi-durable's clock is the app's
(workerd freezes `Date.now()` between I/O).

pikit's workerd lane runs it so in a real Durable Object (`tests/workerd/test/runtime-pi.workerd.ts`):
pi-durable on `storage-do`, a message sent from the Worker's App by RPC, its run driven in the
object's alarm until it answers; a run the object is evicted in the middle of, answered by the next
instance; a model error's backoff waited out with the object gone.

It registers the wakeup handler `runtime-pi.drive`, and asks for it whenever a run may be left going:
after a `dispatch` or a `resume` that leaves a run in the conversation (before `dispatch` resolves,
so a channel acknowledges its platform only once a wakeup will drive it), and at start when pi-durable
may have work pending: its tables exist. In a storage where they were never made (a new object, an
owner's object that never held a conversation) start asks for nothing, so the object gets no alarm. The handler:
1. opens pi-durable if this instance has not (a new instance after an eviction): what it finds resumes,
   and a run's end an eviction left unlogged is logged;
2. resumes the conversations holding pending messages that this App is not driving (a message it
   never answered: as at start, through `recover`, abandoned after `abandonPendingAfterHours`);
3. waits until this App drives no run, or until its slice ends;
4. asks again at once when runs are still going. When what is left only sleeps until a time (a model
   retry's backoff, a deferred response's poll: pi-durable's sleeping tasks, kept in the storage), the
   runtime asked for a wakeup at that time (its `onIdleUntil`). pi-durable keeps no timer for a
   sleeping task here (`onWake`), so the object can be evicted until then; the wakeup's step 3
   resumes the task once due, in this instance or a new one.

After a storage error closed pi-durable (the runtime's `onFailure`), runtime-pi asks for the handler
after the backoff above; its step 1 opens pi-durable again, and what the failure left goes on. If the
storage is still down, that open fails and the handler rejects: the wakeups provider runs it again
after its own backoff (the `wakeups` contract never gives up).

A request carries nothing: the handler reads what to do from pi-durable each time. So a handler that runs twice (delivery is at least once), late, or in a new object after an
eviction does the right thing. An object evicted mid-run is started again by its alarm, and the run
resumes from the storage under pi-durable's replay rules (a `safe` tool's interrupted call runs again;
an `unsafe` one's gives the model an interrupted result).

**How slices meet the budgets.** Each alarm is an invocation with its own budget, measured on the Free
plan: 30 s of CPU (waiting on the network does not count), 50 subrequests, 15 minutes of wall clock,
about 200 MB of memory. The slice deadline is the provider's (60 to 90 s on Cloudflare): a slice mostly
waits on the model, so its CPU stays far under 30 s; a few model and tool calls fit in 50
subrequests; and it ends long before 15 minutes. A long run is a sequence of short alarms, each with a
fresh budget. An alarm the platform cuts (a deploy) is retried, and the cut slice asked for the next
one already or runs again: either way the run continues from the storage.

**What still runs in memory, and why that is fine.** The run itself, while the handler waits for it
(the handler's alarm is the event that keeps the object alive), and the events' listeners. If the
object is evicted between a run's end and its log, the next opening of pi-durable (the next handler
run, at the latest) logs and announces it.

## Long conversations

Two bounds keep what a long conversation sends the model, and the memory that builds it, in check. They apply to
every agent, with nothing to name.

**Images in a request** (`requestImages`). pi-durable keeps every image of a conversation (a `read` of a PNG, a
screenshot, a person's attachment) and sends all of them with every model request, and Pi reads none of a model's
request limits. In production a designer's thread read 178 rendered frames (25 MB of base64): every request was
27 MB, and building it ran the conversation's Durable Object (128 MB) out of memory on every turn. So each request
carries its newest images within bounds: replayed oldest first, once the kept ones pass a trigger the oldest are
left out until they are back under the target.

| Config | Default | |
|---|---|---|
| `requestImages.triggerBytes` | 8 MiB (8,388,608) | base64 bytes past which the oldest are left out... |
| `requestImages.targetBytes` | 4 MiB (4,194,304) | ...until the kept ones are at most this |
| `requestImages.triggerCount` | 100 | images past which the oldest are left out (Anthropic's limit for its 200k-window models)... |
| `requestImages.targetCount` | 80 | ...until at most this many are kept |

For a provider that takes 30 images a request at most:

```json
"runtime-pi": { "requestImages": { "triggerCount": 30, "targetCount": 20 } }
```

- **The cut moves in steps**: only once the newer images add `trigger - target` again (~4 MiB, or 20 images), so
  between two moves every request begins the same and the provider's prompt cache holds. A target must be below
  its trigger: start refuses otherwise.
- **In place**: an image of a tool result becomes a text in that same result, naming the file to read again (the
  call's `path` argument) and whether the model has seen it ("You saw it before, and what you concluded from it
  still stands...") or not ("You have not seen it: newer images filled the room..."), worded so the model does
  not re-read them all. An image of a person's message becomes the same text without a file.
- **Only the request changes**: the transcript (and the dashboard) keeps every image, and the next request
  computes the same cut from it. Each request that left images out is logged (info: `omitted`, `omittedBytes`).
- **After the agent's extensions**: it is the runtime's own extension, `pikit.request-images`, which every
  conversation selects after its agent's (pi-durable runs `beforeRequest` hooks in that order), so images an
  extension adds are bounded too.
- **Broken images, never sent**: first, an image that is not a whole PNG, JPEG, GIF or WebP file (a `read` the
  model called beside the `bash` still writing that file: Pi runs a turn's calls at the same time) becomes a text
  in its place, naming the file to read again once it is written. Anthropic refused every later request of a
  conversation that held one (400 "Could not process image"); since the transcript is unchanged and every request
  leaves it out, a conversation already blocked works again at its next message. Logged (warn: `dropped`,
  `paths`). A test of yours whose images reach a model request needs whole files: `WHOLE_IMAGES` of
  `@pikit/pi-adapter/testing`.

**Compacting before the window is full** (`compaction.maxContextTokens`, unset by default). pi-durable compacts a
conversation by its model's window: with a 1M-token model (`anthropic/claude-opus-5-5`), at ~950k tokens, and every
request carries the whole history until then. With `maxContextTokens`, every model whose window is larger compacts
as if its window were that: past `maxContextTokens - 16,384` tokens (pi-durable's reserve) the next request waits
for a compaction, and one starts in the background from 32,768 tokens below that. A provider-failover chain
compacts by its first model's window, so it is bounded the same way; a smaller model keeps its own window.

A 1M-token model compacting as a 200k one does:

```json
"runtime-pi": { "compaction": { "maxContextTokens": 200000 } }
```

It must be above 36,384 (the reserve plus the 20,000 tokens pi-durable keeps verbatim): start refuses otherwise.
After a compaction pi-durable reads only the entries from the summary on to build a request, so it also bounds the
memory a conversation's object holds, not only the tokens it sends (`@pikit/pi-adapter`'s README, "Compacting
before the window is full", has the evidence).

**Limits.**
- `requestImages` does not make the history smaller: until a compaction, every image stored since the last one is
  loaded to build each request, and only the body sent shrinks. What bounds that is compaction, which counts
  tokens, not bytes: the provider's count of the last request (which holds only the images kept) plus pi-ai's
  estimate of what followed (~1,372 tokens an image, whatever its size). So the images left out no longer count
  at all: a thread that reads images with little text between them grows in memory until its text, and the
  images kept, pass the compaction threshold. Set `maxContextTokens` where conversations read many images; a
  compaction triggered by the stored images' bytes is not there yet (upstream proposal 20).
- One budget for every model: a model's own limits (pi-ai's `inputLimits`, a provider that takes 20 images) are
  not read; lower `requestImages` for them. A request refused as too large is not retried with a smaller cut.
- Images in a nested call's result (a program's `executeTool`) are not the model's and are not touched.
- A summary may be as long as the model's `maxTokens` (pi-durable allows 80% of the reserve, which
  `maxContextTokens` makes large); the summary prompt asks for a concise one.

## Pi extensions

Not supported: running unmodified Pi coding-agent extensions was dropped with the move to
`@earendil-works/pi-durable`, whose own extensions will replace it.

## Your agents

A component of your own provides your agents:

```ts
import { defineComponent } from "@pikit/core";
import support from "../agents/support/agent.ts";

export default defineComponent({
  name: "agents",
  setup(pikit) {
    pikit.provideKeyed("agent.definition", support.name, support);
  },
});
```

## Tools

An agent gets the tools it names, and only those:

```ts
defineAgent({ name: "ops", model: "anthropic/claude-sonnet-4-6", tools: ["read", "bash", lookupTicket] })
```

A name (`"bash"`) is a tool that a `tool-*` component provides. An object (`lookupTicket`) is a tool
of your own: pi-durable's `defineTool` (from `@pikit/pi-adapter/tools`), with its `replay` (`"safe"`
runs it again when a run resumes after a crash; `"unsafe"`, the default, gives the model an
interrupted result). Installing `tool-bash` gives no agent a shell until one of them names `bash`.

A tool of your own that more than one agent names, or that needs a capability (a secret,
`execution`), is a `defineComponent` providing it as `agent.tool` under its name.

## Agents that change with the conversation

An agent can keep a JSON state per conversation and choose its model, system prompt and tools from it
(`agent.state`, @pikit/contracts' agent-state.ts):

```ts
defineAgent({
  name: "release",
  model: "anthropic/claude-sonnet-4-6",
  tools: ["read", advance],
  state: { phase: "testing" },
  prepare: (state) => (state.phase === "deploying" ? { tools: ["read", "bash", advance] } : {}),
});
```

`prepare` gives the conversation's agent for its state as it is then; what it leaves out keeps the
static value. It runs where its inputs change (when a message is admitted, with every state update,
and when pi-durable reopens), so the agent of each model request is always `prepare` of the state at
that moment: **a tool's state update applies from the run's next model request**, not from the next
run. A tool changes the state of the conversation it runs in through its context:
`await context.value(AGENT_STATE)?.update({ phase: "deploying" }, context)`. The state lives in the
conversation (a pi-durable document): it survives restarts and starts again from `state` after a reset.

Tool names only `prepare` returns cannot be checked at start. If `prepare` throws, or names a tool, an
extension or a model nothing provides, the conversation gets the static definition and the error is
logged.

`prepare` is the simple path: pure and synchronous, from the state. Anything that reads a store, waits,
or must see each model request or tool call is an extension.

## Live overrides

With `settings` installed (`settings-store`, installed with the dashboard), an operator changes an
agent's **system prompt**, **model** (one a provider with credentials has), **thinking level** (one of
`THINKING_LEVELS`; its default the definition's, else `off`), **tools** and **skills** (on or
off, among those its definition names) from the dashboard's Settings, **Agents**, with no
deploy and no restart ([features/settings.md](https://github.com/ajarellanod/pikit/blob/main/features/settings.md)). The definition still owns the agent (SPEC §6): the
overrides are data over it (`overrides.ts`).

Its section (`settings/`) is Agents' first part (order 0, "In the project's code"; agents-live's live
agents follow it in the same entry): the code's agents, each with its model, how many tools and skills it
has and "changed here" when overridden; Edit opens the agent's page in place of the list (the dashboard's
`agent-editor`: "← Agents" or Escape goes back), with tabs: General (model, thinking level, system prompt), Tools and
Skills (searchable switches grouped by family, `delegate_*`, each with its one line, "All on" / "All off"
per family). Each change saves at once; "Use default" drops the override. It edits runtime-pi's settings only.

- **Declared at start** as runtime-pi's settings: one optional object per agent, its schema built from
  the App (the models of the providers with credentials, the tools and skills the definition names), its
  `default`s the definition's (what the dashboard shows), its defaults none. A value outside it is refused
  when set, and left out when read (a deploy removed the model, or its provider's credentials: settings-store
  leaves out that agent's whole override, logged, and the definition answers instead of every run failing).
- **Only usable models are offered**: a provider counts when it has credentials at start (the same check
  as an agent's provider: no network call, nothing refreshed: a stored credential or its API key in the
  environment; with `model.credentials`, the store's one `list()`, awaited only here, never a read per
  provider). A provider installed with no key offers none of its models. One logged in later (or whose
  key is set later) shows its models after the next start; the agent's own definition's model is always
  offered.
- **Read** before every admission, every resume and `/compact`, and every run of the driving wakeup; on
  a server also at start. The agent of each model request is then the definition, `prepare` of the state,
  and the override over what `prepare` gave: a restart, a reopened Harness and an evicted object build
  the same agent, and a change applies to every conversation's next run (one already going keeps its
  agent until the next of these).
- **Failing safe**: an override the runtime cannot resolve makes the run use the definition, logged as
  `prepare`'s failures are; settings that cannot be read keep the ones read last, logged.

## Live agents

With `agent.directory` installed (`agents-live`: agents an operator creates in the dashboard), a
conversation's agent is its `agent.definition`, else the directory's agent of that name.

- **Read** with the overrides (before every admission, resume, `/compact` and driving wakeup; on a
  server also at start), so a new agent answers its first message with no restart and a change applies
  to the next run. A directory that cannot be read keeps the agents read last, logged.
- **Checked when used, not at start**: a live agent must name a model an installed provider has, and
  installed tools, extensions and skills (`read`, `write`, `edit`, `bash` with an execution), as the
  code's agents must at start. A message to an agent that is neither the code's nor a live one that checks
  fails its admission (`dispatch` rejects), saying why.
- **Overrides** apply to a live agent as to any: with a directory, runtime-pi's settings accept an
  override for any other agent name, among the installed models, tools and skills.
- Until the directory was read once in this App, a conversation of a name the code does not have is not
  resumed at start, nor abandoned as having no agent: its agent may be live.

## Agent extensions

What an agent does besides its model, prompt and tools is a Pi extension (`defineExtension` from
`@pikit/pi-adapter/extensions`): system prompt sections (async; they read the conversation's documents),
hooks on model requests (`beforeRequest`, `afterResponse`, `onYield`, `afterTools`), tool calls
(`beforeTool` blocks or rewrites, `afterTool`) and compaction (`beforeCompact`), tool wrappers, durable
tasks, and tools. A component provides one under its name, and an agent runs with the ones it names, in
that order, after its own tools:

```ts
pikit.provideKeyed("agent.extension", "memory", defineExtension({ name: "memory", sections: [recall], tools: [remember] }));
defineAgent({ name: "assistant", model: "anthropic/claude-sonnet-4-6", extensions: ["memory"] });
```

Only the agents that name an extension run with it, as with tools: installing one changes no agent, and
agents that share one list it (`const shared = ["memory", "guard"]`). An extension's tools come with
it, and run with `CONVERSATION`, `AGENT_STATE` and `RUN_REQUESTS` like the agent's (its sections and
hooks too); one of the same name as an agent's tool replaces it. Its state is a document
(`defineDoc`, committed with the transcript, surviving restarts) or the app's `storage.sql`. Names
starting with `pikit.` are the runtime's own (`pikit.request-images`, which every conversation selects after
the agent's extensions: "Long conversations" above).

**Which tools a conversation is offered.** An extension may choose, per conversation, which of its
tools the agent has (memory-recall's and tool-space-files' `project_*` tools in a project's space,
their own elsewhere):

```ts
pikit.provideKeyed("agent.extension", "memory", offerTools(defineExtension({ name: "memory", tools }), async (conversation, ctx) =>
  (await inProject(spaceOf(conversation), ctx)) ? ["project_note", "project_rule"] : ["remember", "recall"]));
```

The runtime asks at each admission, before the admission's commit (so it may call a store), and keeps
the answer with the conversation: a restart or a state update offers the same until the next message.
A tool not offered is never sent to the model, and a call to it by name is refused (`tool_unavailable`)
without running. A failing choice (a throw, a wrong answer, 5 s without one) keeps the conversation's
last answer, or offers none of that extension's tools when it has none; the message is answered all
the same. `@pikit/pi-adapter`'s README, "Offered tools", has the details.

**Who a run answers.** Each message's `sender` (the channel's user, the dashboard's operator, a
delegating agent) is kept with it and given to the run that takes it: `await
context.value(RUN_REQUESTS)?.list(context)` lists the run's requests, each with its sender, in a tool,
a section or a hook, after a restart too. `agent.dispatched` carries it too (`sender`, as the request
gave it, a duplicate's included; absent when it had none), so a listener knows whose activity it is (a
channel's user, or the dashboard's operator for a follow-up). The transcript keeps both: each message
is placed as a `pikit.input` entry with its request id and sender, which `agent.observe` gives as the
entry's `requestId` and `sender` (a dashboard tells an operator's message from the user's by them). A conversation's owner
(`ConversationRef.owner`) is `conversations.registry`'s: the runtime records none, and its events and
runs carry none, whatever ref a caller gave; read it from the registry.

## Skills

An agent's skills are `SKILL.md` files (the Agent Skills format Pi's coding agent reads), given as
data. The project installs them once, as its catalog (`agent.skill`, one per name), and each agent
names the ones it knows, as it names its tools:

```ts
// a project component (src/extensions/skills.ts), as src/extensions/agents.ts provides the agents:
import review from "../skills/review/SKILL.md" with { type: "text" };
const skill = defineSkill(review, { name: "review" });
pikit.provideKeyed("agent.skill", skill.name, skill);
// on a server, a skill whose folder has scripts: defineSkill(text, { name: "review", location: "/app/src/skills/review" })

// an agent:
defineAgent({ name: "assistant", model: "…", skills: ["review"] });
```

A skill installed and named by no agent is no agent's. The runtime refuses to start when an agent names
a skill nothing provides, or when a skill is provided under a name that is not its own. An agent may
also hold a skill of its own (`skills: [defineSkill(text)]`), which no other agent has.

The runtime lists each skill's name, description and location in a system prompt section (the same
text on every request) and gives the agent the tool `skill`, which returns a skill's instructions by
name (replay `safe`). A skill's scripts run only through the agent's own tools (`bash`, `read`), from
its location. `prepare` may change the skills with the state. An agent with skills may not have a tool
of its own named `skill`.

## Tests

`runtime-pi.test.ts` is copied with the component and runs in your project. It uses the scripted
model from `@pikit/pi-adapter/testing`, so it needs no API key. It covers:
- the `agent.runtime` conformance suite (queued messages batched into the next run, a worker that died
  mid-run), with and without `wakeups`;
- the lifecycle conformance suite, the same ways;
- a run that died mid-way resumed at start, with no new message, and its answer in `agent.submissions`;
  an answer in `answers` at the next start;
- `partialEveryMs` reaching the runtime: `0` emits `agent.partial` at each commit of a streamed answer,
  a long period one;
- `resume.ts`: which messages are abandoned after `abandonPendingAfterHours`, and that a `pending()`
  that never answers does not hold `stop`;
- `wakeups`: a run that died mid-way completed by the next App's wakeup; a long run driven over
  several slices, each cut asking again at once; a model retry's backoff as a wakeup at its time, with
  nothing running the retry meanwhile; stop cancelling a waiting handler, which asks again;
- the start failures above, and a stored credential reaching the provider; with `model.credentials`,
  a start that awaits no call to the store (one `list()`, no read), the agents' check at the first
  admission (a warning once; a list that fails refuses that admission, the next lists again), and no
  drive wakeup at start where pi-durable's tables were never made;
- an agent's named tools and skills being the installed ones (a skill loaded by name), and the start
  failures for a skill nothing provides or provided under another name;
- an agent whose `prepare` gives it a tool once another tool moved its state on;
- `/stop`, `/status`, `/tasks`, `/cancel` under the `agent.command` suite (nothing running, no task,
  an id that is none), and a held run: `/status` says it and the message waiting, `/stop` aborts both,
  then nothing runs. tool-delegate's `app.test.ts` (a repository test) runs `/tasks` and `/cancel` on
  real delegations: another conversation's id not found and its task left running, a cancel told once,
  a task that ended not stopped. The workerd lane (`tests/workerd/test/commands.workerd.ts`) types
  them in a chat on Cloudflare, `/stop` while the object's alarm drives the run.

`overrides.test.ts` covers the live overrides (with a `settings` double): an override changing the next
run's system prompt, model and tools, the same agent after a restart, and the definition again once it
is taken away; the declared schema (the providers' models, the definition's tools and skills); only the
models of providers with credentials offered, and an override naming another left out when read (the
definition answers); an
override over what `prepare` gives, skills turned off among the definition's.

`live-agents.test.ts` covers the live agents (with a directory double): one made after start answering
its first message, a change applying to the next run, a name that is no agent and live agents that
cannot run here failing their admission (a skill nothing provides among them), a live agent knowing
only the skills it names, a live agent's override (its skills off), a directory that cannot be read.

`extensions.test.ts` takes an agent extension through a real App: an async section reading a
document its tool wrote, a `beforeTool` hook that blocks, a `beforeRequest` hook, per-agent selection,
the start failures, and the extension's state across a restart. `offer-tools.test.ts` takes
`offerTools` through one: per conversation by space, a tool not offered refused by name without
running, asked again at each admission, kept across a restart (a resumed run offered the same
without asking), a failing choice closed then keeping its last answer, and nothing asked when no
extension declares one.

`long-conversations.test.ts` takes the two bounds through a real App: a tool returning 101 images and what the
model is sent next (80, the 21 older a text naming the call's path, unseen then seen) with no config and an
agent naming no extension, `requestImages` configured, a conversation on a 1M-token scripted model compacting
once past `compaction.maxContextTokens` and not without it, and the start failures.

`component.json` is generated from `setup` by the CLI (`pikit registry validate`) and is not written
by hand; the test "what setup declares" pins it.

## Team commands

For anyone the channel admits in that chat (`audience: "user"`: the person in the thread is who sees
the agent stuck), each acting on the conversation it is typed in only (`commands.ts`):
- **`/stop`** aborts the run going (`agent.runtime`'s `abort`: running tools see their signal) and the
  messages waiting for the next one; background tasks go on. Nothing running: "Nothing is running."
- **`/status`**: the agent, running or idle, how many messages wait, how many background tasks run:
  pi-durable's `pi.live` and `pi.inbox` (`DurableRuntime.status`) and the tasks' record, read, nothing
  written.
- **`/tasks`**: the background tasks this conversation delegated (tool-delegate's `delegate` with
  `wait: false`): id, agent, status, and for a running one when it started and its latest step.
- **`/cancel <id>`**: stops one, as the agent's `delegate_cancel` does (reported to the conversation as
  stopped, once; a task that ended is left as it is). An id another conversation started is not found.

The tasks are `DurableRuntime.delegations` (the adapter's `delegation.ts`): the code path the
delegation tools take, through the Harness instead of a tool call's `api`, scoped to the conversation
given. They live here, not in tool-delegate: this component uses every `agent.tool`, so a tool's
component cannot use what this one provides (a dependency cycle the kernel refuses). The scope is the
conversation: in Google Chat each thread is one, so `/tasks` lists that thread's tasks only (a
space-wide view would need an index: open). On Cloudflare they run in the conversation's object,
where its runtime is; after `/cancel` a wakeup is asked for, so the stopped task's report is driven.

## /compact and model.complete

- **`/compact [what the summary keeps]`** is Pi's command, registered through `agent.command` as any
  component's is (admin-api lists it in the dashboard's "/" and runs it in the conversation): it
  compacts that conversation now with pi-durable's manual compaction (`DurableRuntime.compact`): its
  older entries are summarized by its agent's model, with what follows the command as the summary's
  instructions, and the model reads the summary from then on; the entries stay in storage and in the
  transcript. It waits for the summary, and answers whether anything was cut ("Nothing to compact" for
  a conversation shorter than what pi-durable keeps verbatim, `keepRecentTokens`).
- **`model.complete`** asks one of the App's models for a text once (`createModelComplete` in the
  adapter: pi-ai's `completeSimple` over the same models, providers and credentials as the agents):
  no conversation, no tools, not counted in any conversation's usage. A model the providers do not
  have, a failed call or a cancelled context is a rejection. `maxTokens` is the answer's text: a
  reasoning model gets 2,048 tokens more to think in, and one whose thinking cannot be turned off
  (`openrouter/z-ai/glm-5.3-flash`) thinks at the least it allows. It passes `createModelCompleteConformance`
  (`runtime-pi.test.ts`, with the scripted faux model), and `/compact` the `agent.command` suite.


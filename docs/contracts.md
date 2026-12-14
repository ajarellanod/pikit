# Contracts

A contract is a capability's interface, its guarantees, and a conformance suite every provider runs.
The kit's contracts are in [packages/contracts/src](../packages/contracts/src) (`@pikit/contracts`);
those whose types are Pi's are in [packages/pi-adapter/src/types.ts](../packages/pi-adapter/src/types.ts)
(`@pikit/pi-adapter`). The kernel defines none. Each source file's header is the full statement of
its contract; this page summarises it.

The catalogue ([capabilities.ts](../packages/cli/src/registry/capabilities.ts)) gives each capability
its mode, one line, and a stability. Every one is `experimental` except `agent.definition` (`stable`
by decision). `pikit registry capabilities` prints the catalogue with the providers and users read
from every `component.json`; the tables below come from it.

Suites are in `@pikit/contracts/testing` ([testing/index.ts](../packages/contracts/src/testing/index.ts))
unless said otherwise. Each returns `ConformanceCase[]` for any test runner:

```ts
for (const c of createChannelConformance(() => myFixture())) test(`${c.group}: ${c.name}`, () => c.run());
```

## Overview

| Capability | Mode | Provided by | Used by (`?` = optional) | Suite |
|---|---|---|---|---|
| `agent.runtime` | single | runtime-pi | admin-api, admin-approvals, channel-google-chat, channel-http, channel-telegram, channel-telegram-webhook, channel-web, scheduler-admit | `createAgentRuntimeConformance` |
| `agent.conversations` | single | runtime-pi | conversations-file, conversations-kv | none of its own |
| `agent.submissions` | single | runtime-pi | channel-google-chat, channel-telegram, channel-telegram-webhook, channel-web, memory-summaries, channel-http? | `createSubmissionsConformance`, `createFeedConformance` |
| `agent.observe` | single | runtime-pi | admin-api, channel-web, conversations-directory, memory-summaries | `createAgentObserveConformance` |
| `agent.definition` | keyed | the project | admin-api?, agents-live?, channel-web?, conversations-directory?, execution-gondolin?, execution-remote?, extension-pikit-self?, router-basic?, router-rules?, runtime-pi?, tool-delegate?, tool-notify? | none (`defineAgent` validates) |
| `agent.directory` | single | agents-live | admin-api?, channel-web?, router-rules?, runtime-pi? | `createAgentDirectoryConformance` |
| `agent.tool` | keyed | artifacts-sql, tool-ask-user, tool-bash, tool-delegate, tool-edit, tool-fetch, tool-mcp, tool-notify, tool-read, tool-schedule, tool-websearch-brave, tool-websearch-gemini, tool-write | admin-api?, agents-live?, runtime-pi? | none |
| `agent.skill` | keyed | the project | admin-api?, agents-live?, runtime-pi? | none (`defineSkill` validates; runtime-pi checks each key is its skill's name) |
| `agent.extension` | keyed | extension-approvals, extension-house-rules, extension-pikit-self, extension-tracing, memory-recall, projects-context, tool-space-files | agents-live?, runtime-pi? | none |
| `mcp.auth` | keyed | tool-mcp-oauth | tool-mcp? | none (tool-mcp-oauth's own tests; one provider) |
| `agent.command` | keyed | admin-api, memory-recall, runtime-pi | admin-api?, channel-google-chat?, channel-telegram-webhook?, channel-telegram?, channel-web? | `createAgentCommandConformance` |
| `conversations.registry` | single | conversations-file, conversations-kv | admin-api, channel-google-chat, channel-http, channel-telegram, channel-telegram-webhook, channel-web, conversations-directory, memory-summaries, scheduler-admit | `createConversationRegistryConformance` |
| `conversations.directory` | single | conversations-directory | admin-api, channel-google-chat?, channel-web | `createConversationDirectoryConformance` (passed by `createMemoryDirectory` and conversations-directory) |
| `outbound.queue` | single | outbound-durable | tool-notify, admin-api?, channel-google-chat?, channel-telegram-webhook?, channel-telegram?, channel-web? | `createOutboundQueueConformance` |
| `storage.sql` | single | storage-do, storage-sqlite | approvals-sql, artifacts-sql, channel-web, conversations-directory, credentials-do, memory-sql, memory-summaries, projects-sql, provider-failover?, repo-github-app, scheduler-sql, settings-store, storage-kv-sql, tool-mcp-oauth, tool-space-files | `createSqlDatabaseConformance` |
| `storage.sqlite` | single | storage-do, storage-sqlite | outbound-durable, runtime-pi | `createSqliteDatabaseConformance` |
| `storage.kv` | single | storage-kv-sql | channel-google-chat, channel-telegram, channel-telegram-webhook, channel-web, conversations-kv, tool-notify, health-registry?, tool-mcp? | `createKeyValueConformance` |
| `storage.blob` | single | storage-blob-fs, storage-blob-s3 | artifacts-sql, execution-cloudflare-sandbox, tool-space-files, execution-boat?, execution-gondolin?, workspace-local? | `createBlobConformance` |
| `actor.mailbox` | single | actors-do, mailbox-local | admin-api, admin-approvals, approvals-sql, artifacts-sql, channel-google-chat, channel-http, channel-telegram-webhook, channel-web, conversations-directory, credentials-do, memory-sql, projects-sql, provider-failover?, repo-github-app, scheduler-admit, scheduler-routines, settings-store, tool-mcp-oauth, tool-notify, tool-space-files | `createMailboxConformance` |
| `actor.inbox` | single | actors-do, mailbox-local | admin-api?, admin-approvals, approvals-sql, artifacts-sql, channel-google-chat?, channel-http?, channel-telegram-webhook, channel-web?, conversations-directory?, credentials-do, memory-sql, projects-sql, provider-failover?, repo-github-app, scheduler-admit, scheduler-routines, settings-store?, tool-mcp-oauth, tool-notify, tool-space-files | `createMailboxConformance` |
| `wakeups` | single | actors-do, wakeups-timers | channel-google-chat, channel-telegram-webhook, channel-web?, conversations-directory?, execution-do?, memory-summaries, outbound-durable, projects-sql, runtime-pi?, scheduler-sql, tool-space-files | `createWakeupsConformance` |
| `http.route` | keyed | admin-api, admin-approvals, admin-proposals, artifacts-sql, channel-google-chat, channel-http, channel-telegram-webhook, channel-web, credentials-do, execution-cloudflare-sandbox, execution-serve, health-registry, projects-sql, repo-github-app, settings-store, tool-mcp-oauth | server-bun? | `createHttpRouteConformance` (run by servers) |
| `admin.auth` | single | admin-auth-token | admin-api, admin-approvals?, admin-proposals?, channel-web?, credentials-do?, health-registry?, projects-sql?, repo-github-app?, settings-store?, tool-mcp-oauth? | `createAdminAuthConformance` |
| `secrets` | single | secrets-env, secrets-workers | admin-auth-token, artifacts-sql, channel-google-chat, channel-http, channel-telegram, channel-telegram-webhook, channel-web, email-resend, email-ses, execution-boat, execution-cloudflare-sandbox, execution-remote, execution-serve, repo-github-app, repo-github-token, storage-blob-s3, tool-websearch-brave, tool-websearch-gemini, execution-gondolin?, extension-tracing?, provider-failover?, runtime-pi?, tool-mcp? | `createSecretStoreConformance` |
| `settings` | single | settings-store | agents-live, channel-google-chat?, channel-web?, repo-github-token?, router-basic?, router-rules?, runtime-pi? | `createSettingsConformance` |
| `repo.github` | single | repo-github-app, repo-github-token | proposals-github | `createGitHubConformance` |
| `proposals` | single | proposals-github, proposals-local | admin-proposals, execution-do?, execution-gondolin?, extension-pikit-self? | `createProposalsConformance`, `createProposalsServeConformance` (a `path` remote's `serve`) |
| `health` | single | health-registry | channel-telegram?, extension-tracing?, outbound-durable?, provider-failover?, server-bun?, tool-mcp-oauth? | `createHealthConformance` |
| `email.send` | single | email-resend, email-ses | artifacts-sql?, channel-web? | `createEmailSenderConformance` |
| `model.complete` | single | runtime-pi | conversations-directory?, memory-summaries | `createModelCompleteConformance` |
| `model.provider` | keyed | provider-anthropic, provider-failover, provider-faux, provider-openai, provider-openai-compatible, provider-openrouter | agents-live?, provider-failover?, runtime-pi? | none |
| `model.credentials` | single | credentials-do, credentials-file | provider-failover?, runtime-pi? | `createCredentialStoreConformance` (`@pikit/pi-adapter/testing/neutral`) |
| `execution` | single | execution-boat, execution-do, execution-gondolin, execution-local, execution-remote | artifacts-sql, channel-google-chat?, channel-telegram?, channel-telegram-webhook?, channel-web?, tool-edit, tool-read, tool-space-files, tool-write, workspace-local, runtime-pi? | `createDurableExecutionConformance` (`@pikit/pi-adapter/execution/testing`) |
| `execution.shell` | single | execution-boat, execution-do, execution-gondolin, execution-local, execution-remote | tool-bash | same |
| `approvals` | single | approvals-sql | admin-approvals, extension-approvals | `createApprovalsConformance` (approvals-sql's `conformance.ts`) |
| `workspace` | single | execution-boat, execution-gondolin, execution-remote, workspace-local | execution-serve, artifacts-sql?, channel-google-chat?, channel-telegram?, channel-telegram-webhook?, channel-web?, runtime-pi?, tool-bash?, tool-edit?, tool-read?, tool-space-files?, tool-write? | `createWorkspaceConformance` (`@pikit/pi-adapter/testing/neutral`) |
| `scheduler` | single | scheduler-sql | scheduler-admit, scheduler-routines, tool-schedule | `createSchedulerConformance` (scheduler-sql's `conformance.ts`; declared by scheduler-sql, below) |
| `memory` | single | memory-sql | memory-recall, memory-summaries, channel-web?, projects-context?, projects-sql? | `createMemoryConformance` (memory-sql's `conformance.ts`; declared by memory-sql, below) |
| `artifacts` | single | artifacts-sql | admin-api?, channel-web? | experimental: provider and HTTP cases |
| `projects` | single | projects-sql | projects-context, artifacts-sql?, channel-web?, memory-recall?, tool-space-files? | `createProjectsConformance`, with `changeLogCases` |
| `space.files` | single | tool-space-files | channel-web?, projects-context? | `changeLogCases` in its provider's suite (tool-space-files' `space-files.test.ts`, and the workerd lane) |
| `principals` | single | none | artifacts-sql?, channel-web?, memory-recall? | none (no kit provider: neural-agents' people directory) |
| `document.convert` | single | convert-workers-ai | channel-web?, tool-space-files? | none (one provider: convert-workers-ai's tests against a fake binding) |

Four more suites check behaviour rather than one capability: `createChannelConformance` (what every
channel does with a message and its answer: channel-http, channel-telegram, channel-telegram-webhook, channel-web),
`createConversationDescribeConformance` (a channel's stage of the `conversation.describe` pipeline,
below: channel-google-chat, channel-http, channel-telegram, channel-telegram-webhook, channel-web),
`createConversationAudienceConformance` (a membership provider's stage of the `conversation.audience`
pipeline, below: projects-sql, planned)
and `createConvergenceConformance` (kill the process after each commit, restart, check it converges:
outbound-durable, and answer delivery over storage-kv-sql in this repository). `@pikit/core/testing`
has `createLifecycleConformance`, which almost every component runs.

---

## Agent

### `agent.runtime` ([agent.ts](../packages/contracts/src/agent.ts))

Runs the agents. One per App.

```ts
interface AgentRuntime {
  dispatch(request: AgentRequest, ctx): Promise<Admission>;   // { kind: "started" | "queued" | "duplicate", requestId }
  abort(conversation: ConversationRef, ctx): Promise<void>;
  resume(conversation: ConversationRef, ctx): Promise<void>;
}
```

- `AgentRequest` is `{ requestId, conversation, prompt, images?, whenBusy?, sender?, parts? }`. `ConversationRef` is
  `{ key, agent, conversationId, channel?, space?, origin? }`: the channel's key, the agent's name, the runtime's
  conversation, and the channel the conversation belongs to for good (`telegram`, `http`, `dashboard`,
  `delegate`). `conversations.registry` records the channel with the key's first resolve; the runtime
  records it with the conversation, so a run sees it (`CONVERSATION`, `PrepareContext`, its `workspace`)
  even when the ref that reached it has none (an operator's action). It is for treating a channel's
  conversations apart (a directory, a prompt), never for finding where an answer goes. Settlements
  (`AgentResult`, `agent.submissions`) do not carry it.
- `space` is the place several conversations share, when the channel's conversations share one: a
  Google Chat space whose threads are each a conversation, a web chat project whose chats are. The
  channel gives it (`AdmitOptions.space`), `conversations.registry` records it with the key's first
  resolve and the runtime with the conversation, for good, as the channel. It is for what the
  conversations of a place share (memory, saved files); read it with `spaceOf(ref)`, which gives the
  origin's space, else the origin's key (a private chat is its own space, a delegated task is in its
  origin's). Never for finding where an answer goes, and not an access boundary by itself. See
  [features/spaces.md](../features/spaces.md).
- `origin` (`ConversationOrigin`: a ref without an origin of its own) is where a delegated
  conversation comes from: the conversation a person or a channel opened, from which its tree of
  delegations descends (two delegations deep, still that one). Absent in a conversation that is not
  delegated; read it with `originOf(ref)` (`ref.origin`, else `ref` without the field). The runtime
  fixes it when its delegation creates the conversation, from the delegating one's record, and records
  it with the conversation for good: a run sees it (`CONVERSATION`, `PrepareContext`, its
  `workspace`), also after a restart. It never comes from a ref: `dispatch` ignores a ref's (the suite
  checks it), and the model has no way to give one. It is for code that acts for the person behind a
  delegated task (memory-recall's person, tool-schedule's key, extension-approvals' conversation).
  `agent.submissions` (settlements, `answers`) and `agent.observe` do not carry it.
- `sender` (`Sender`, `{ channel, id }`) is who sent the message, as its producer established it:
  `admitInbound` gives the message's actor (`{ channel, id: actor.id }`), admin-api the operator
  (`{ channel: "dashboard", id }`), tool-delegate's tasks the delegating agent (`{ channel: "delegate",
  id }`). The runtime keeps it with the message, durably, and gives it to the run that takes the
  message (`RUN_REQUESTS`, below) and to a reader of the transcript (`agent.observe`'s
  `TranscriptEntry.sender`, with the entry's `requestId`); it is not in the result nor in
  `agent.submissions`.
- `parts` ([Parts](#parts)) are what the message brings to the answer of the run that takes it: what the
  person must see with that answer that the producer, not the run, has (a delegated task's question,
  which its report carries to the delegating conversation). Each must be a part (`partProblem`: a
  kind and a fallback, JSON), or the message is refused and nothing is admitted. The runtime keeps them
  with the message, durably (runtime-pi: in its `pikit.input` entry, with the request id and the sender), so the run's
  result has them once whichever worker ends it, and a reconciliation after a crash logs them as a live
  settlement would; a duplicate brings none. Whoever builds the request bounds them, as images.
- `dispatch` resolves once the message is durable in the runtime (a channel's acknowledgement point),
  not when it is answered. Cancelling `ctx` never stops a run.
- The same `requestId` in one conversation is `duplicate`: nothing runs. This is pikit's inbound
  deduplication (pi-durable's).
- A message to a busy conversation is `queued` by default (`whenBusy: "followUp"`): every follow-up
  queued during a run is taken together by the next run. `whenBusy: "steer"` joins the run in progress
  at its next tool round.
- The answer is not returned. A run's end is the event `agent.settled` (completed or aborted) or
  `agent.failed`, with an `AgentResult` (`requestId` that started it, every `requestIds` it answered,
  `text`, `parts`, `messages`, `usage`, `error`), and is recorded in `agent.submissions.answers`. A run
  resumed after a crash has no caller, which is why.
- A result's `parts` ([Parts](#parts)) are first those of the messages the run took
  (`AgentRequest.parts`), in the order it took them (a steer's with the run it joins), then those its
  tools gave, in the order their results were written. runtime-pi collects a tool's from its result: a
  tool returns `withParts(result, parts)` (`@pikit/pi-adapter/tools`), which checks each part and
  carries them in the result's `details` (`pikit.parts`); a tool that ends the run
  (`control.terminate`) gives an answer of parts and no text.
- Events `agent.dispatched` (every admission) and `agent.started` (with `resumed`) are emitted too, and
  `agent.partial` (`{ conversation, requestId, text }`) while a run goes: the text so far of the response
  the model is writing, for a preview (a placeholder a channel edits). runtime-pi re-emits it from
  pi-durable's live state (`pi.live`'s `generation.message`), at most once per `partialEveryMs` (runtime-pi's
  config, default 1 s) per conversation, and never after the run's end. A notice: one lost costs nothing; the answer is the
  run's result. channel-google-chat writes it into its "Thinking…" placeholder.

Provider: runtime-pi (on pi-durable, through `@pikit/pi-adapter`'s `createDurableRuntime`), the only
one for good: Pi is the only agent runtime (SPEC §3.3), as for every runtime contract below.
Suite: `createAgentRuntimeConformance`, run by runtime-pi with and without `wakeups`, by the adapter,
and in workerd; it also checks a runtime refuses to start with two stewards (`stewardProblem`), that a
message's parts reach its run's result in order and once (a duplicate brings none, a steer's go with
the run it joins), that a message with what is no part is refused with nothing admitted, and that
`dispatch` takes no origin from a ref (its fixture's `hold` reports the `CONVERSATION` it read). Its
in-memory double shows each of these cases fails a runtime that breaks it. That a delegated
conversation gets its origin is the delegation's, tested by the adapter's `delegation.test.ts`.

### `agent.conversations`

`create(ctx): Promise<string>`: a new, empty conversation in the runtime's storage. Only
`conversations.registry` uses it, on a key's first message and on a reset. Provider: runtime-pi (in a
Durable Object, the object's root conversation first).

### `agent.definition` (keyed, provided by the project)

One `AgentDefinition` per agent name: `{ name, model: "provider/modelId", thinkingLevel?, steward?, systemPrompt?,
tools?, extensions?, skills?, state?, prepare?(state, ctx) }`, checked by `defineAgent`. `thinkingLevel` is one
of Pi's levels (`THINKING_LEVELS`: `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`; absent, `off`), sent
with each of its runs' model requests; each model's API maps it to what it has, and a model that does not reason
ignores it. `steward: true` marks
the project's main agent, the one its operators may ask to change it (SPEC §6): at most one per App
(the runtime refuses to start with two: `stewardProblem`, which the `agent.runtime` suite checks),
and only it may name `pikit-self` (extension-pikit-self
refuses to start otherwise). `tools` names `agent.tool`
keys or holds tool objects; `extensions` names `agent.extension` keys; `skills` names `agent.skill`
keys (the project's catalog) or holds skills of the agent's own. An agent gets only what it
names. A skill is an `AgentSkill` (`defineSkill` over a `SKILL.md`, [skill.ts](../packages/contracts/src/skill.ts):
the Agent Skills format Pi's coding agent reads): the runtime lists each one's name, description and
location in a system prompt section and gives the agent the tool `skill` (`SKILL_TOOL`), which loads
one's instructions; an agent with skills may not have a tool of its own named `skill`
(`skillsProblem`). `prepare` is pure and synchronous: from the conversation's state it returns the
fields that change for this run (`thinkingLevel` and `skills` among them). The project provides agents (`src/extensions/agents.ts`); runtime-pi refuses to
start when an agent names a model, tool, extension or skill nothing provides.

### `agent.directory` ([agent-directory.ts](../packages/contracts/src/agent-directory.ts), optional)

Agents that are data: names no component provided at setup (an operator's, made in the dashboard).
`list(ctx)` (by name) and `get(name, ctx)` of `DirectoryAgent`s, JSON: `{ name, description?, model,
systemPrompt?, tools?, extensions?, skills? }`, each one `defineAgent` accepts. Never an `agent.definition`
key, never the steward (no `steward` field, no `pikit-self`); answers are copies; a change applies to
the next read. runtime-pi resolves a name from `agent.definition` first, then here, and checks a live
agent when used (a model, installed tools, extensions and skills), failing that admission otherwise;
router-rules checks a rule's agent here when a message matches it; admin-api lists them (`live:
true`). Provider: agents-live (its settings). Suite: `createAgentDirectoryConformance` (agents-live,
and in workerd over settings-store on storage-do).

### `agent.state`, `CONVERSATION` and `RUN_REQUESTS` (context keys, not capabilities)

The runtime puts all three in the context of everything that runs for a conversation: its tools, and
the system prompt sections and hooks (generation, tool, compaction) of its agent's extensions.

- `AGENT_STATE` ([agent-state.ts](../packages/contracts/src/agent-state.ts)): the conversation's JSON
  state. `get(ctx)`, `update(patch, ctx)` (a shallow merge, committed, one at a time per conversation;
  a non-JSON patch is refused). It lives in the runtime's conversation and restarts from `state` after
  a reset. A tool reads it with `context.value(AGENT_STATE)`. Suite: `createAgentStateConformance`
  (run in the adapter's `prepare.test.ts`).
- `CONVERSATION` ([conversation-context.ts](../packages/contracts/src/conversation-context.ts)): the
  run's `ConversationRef` as the runtime records it (its `channel`, and its `origin` when delegated),
  for code that needs to know whose run it is in; `originOf(CONVERSATION)` for the person behind it.
- `RUN_REQUESTS` ([run-requests.ts](../packages/contracts/src/run-requests.ts)): `list(ctx)`, the
  requests the run in progress takes (its starter, the follow-ups queued with it, the steers that
  joined it), each with its `sender`, read when asked; empty with no run going. Whose memory, which
  rules: code decides with it, never with the model (extension-house-rules' `senderTools`). Suite: the
  `agent.runtime` suite's sender cases (a request's sender, queued requests, a steer joining).

### `agent.skill` (keyed, provided by the project)

The project's skills, its catalog: one `AgentSkill` per name, keyed by `AgentSkill.name`
(`defineSkill(text, { name: <its folder> })`). Agents name the ones they know in `skills`
(`skills: ["review"]`); a skill installed and named by no agent is no agent's, as with tools. runtime-pi
refuses to start when an agent names a skill nothing provides, or when a key is not its skill's name;
a live agent (`agent.directory`) names skills too, checked when used, and agents-live offers the
installed ones. runtime-pi's overrides turn off, live, skills an agent's definition names. Adding or
changing a skill is a change to the project (SPEC §6); choosing which installed skills an agent has is
configuration, as its tools are.

```ts
// a project component, as src/extensions/agents.ts provides the agents:
import review from "../skills/review/SKILL.md" with { type: "text" };
const skill = defineSkill(review, { name: "review" });
pikit.provideKeyed("agent.skill", skill.name, skill);
```

### `agent.tool` (keyed)

One tool per name the model calls it by: pi-durable's `ToolRegistration` (`defineTool` from
`@pikit/pi-adapter/tools`), with its `replay` (`safe`: an interrupted call runs again on recovery;
`unsafe`: the model gets an interrupted result). `component.json`'s `replay.tools` records it. It may
carry a `summary` (`InstalledTool`): one short plain line for an operator, which the dashboard shows
next to the tool (admin-api's `GET /admin/api/agents`; absent, the description's first sentence); the
model never reads it. The kit's tools each write one where they are provided. A tool
that works on `api.env` must use `execution` or `execution.shell`. Registry tools: `read` (safe),
`write`, `edit`, `bash`, `fetch` (unsafe), `websearch` (safe), `delegate`, `delegate_tasks`,
`delegate_steer`, `delegate_cancel` (safe), and tool-mcp's `<server>_<tool>`.

A tool cannot use `agent.runtime` or `conversations.registry` (the runtime uses every tool: a cycle).
What a tool may need of the runtime is in its context, from the runtime's `scope`: besides the keys
above, `AGENT_DELEGATION` (`@pikit/pi-adapter/tools`, Pi-shaped: it takes the call's `api`), the
runtime's delegation on pi-durable's subagents: `run(api, { agent, key, channel, task, sender })`, a child
conversation of another agent owned by the call (stopping the run stops it; a rerun finds it), or
`start(…)`, one that outlives the run, whose answer is admitted to the parent through `dispatch`
(request id `delegate-result:<task id>`); `start` returns the task's id, the call's task id (a rerun
gets the same). The background tasks of the calling conversation, and only its own (another's id is
`not_found`), survive restarts and are controlled with `list(api)` (id, agent, status `running |
completed | failed | aborted`, the answer or failure, at most `RESULT_LIMIT` characters), `progress(api,
id)` (the same, and the child's last `PROGRESS_STEPS` steps, oldest first: its model's text, at most
`STEP_TEXT_LIMIT` characters, or a tool call with its arguments as JSON, at most `STEP_ARGUMENTS_LIMIT`
characters, `running`, `ok` or `error`; and `updatedAt`, when the child last wrote; only reads, from the
child's entries in the parent's storage: what its transcript holds, a secret it typed in a call's
arguments included), `steer(api, id,
message)` (only while running, from the sender the task started with: it joins the child's run, and
a steer that comes after its last tool round runs next and is what the one report answers; never
lost) and `cancel(api, id)` (aborts the child; reported to the parent as stopped once; again, or once
ended, it changes nothing and returns the status). Foreground delegations are the call's, not
listed. Every child conversation is recorded with its origin (`ConversationRef.origin`: the parent's
origin, or the parent), written by the delegation alone. A completed task's outcome carries the
parts of the child's run that answered it (`DelegatedOutcome.parts`: a question its `ask_user` or
`request_approval` asked): tool-delegate gives them with its result (`withParts`) when it waits, and a
background task's report brings them to the parent (`AgentRequest.parts`, with `partsNote` in its
prompt), so they reach the person with the answer of the parent's run that takes it, once. `list`
keeps the answer's text, not its parts. Used by tool-delegate. Tested by the adapter's
`delegation.test.ts` and the workerd lane.

No suite (see [building-components.md](../features/building-components.md), "Contracts without a
suite").

### `agent.extension` (keyed, `@pikit/pi-adapter`)

One pi-durable `Extension` per name (`defineExtension` from `@pikit/pi-adapter/extensions`): system
prompt sections, hooks on model requests, tool calls and compaction, tool wrappers, durable tasks,
tools. An agent runs with the ones it names, in order, after its own tools. Names starting with
`pikit.` are the runtime's: every conversation selects `pikit.request-images` after its agent's
extensions, so its `beforeRequest` hook runs last and bounds the images each request carries (runtime-pi's
`requestImages`), those an extension's hook added included. `offerTools(extension, offered)` (same subpath) lets one choose, per
conversation, which of its tools the agent has: `offered(conversation, ctx)` answers names (or
`undefined` for all), asked by the runtime at each admission before its commit and kept in the
conversation's `ConversationDoc.offered`. Guarantees: a tool not offered is never sent to the model,
and a call to it by name settles `tool_unavailable` without running (nor do nested calls find it);
each conversation has its own answer; a restart, a reopened Harness and a state update keep it until
the next admission; a failure (throw, wrong answer, `OFFER_TIMEOUT_MS`) keeps the last answer, else
offers none of that extension's tools, and never fails the admission; with no extension declaring
one, nothing changes. Tested by the adapter's `offers.test.ts` and runtime-pi's `offer-tools.test.ts`
(Pi is the runtime's only provider). Providers in the registry: extension-house-rules, extension-approvals,
extension-tracing (hooks only: OpenTelemetry spans of each run, with the App's run events).

### `mcp.auth` (keyed, `@pikit/pi-adapter/mcp`, experimental)

One MCP server's OAuth tokens per server name (tool-mcp's `servers` key), as `McpAuth`: pi-mcp's
`AuthProvider` for the one `url` the tokens were obtained for. `token()` resolves the token to send or
rejects with `McpOAuthAuthorizationRequiredError` saying how to log in; `onUnauthorized({ token })`
replaces a rejected token once across the deployment (refresh tokens rotate). No token, refresh token
or client secret in an error or a log. Provider: tool-mcp-oauth (one owner actor keeps the logins and
makes the refreshes; its tests and the workerd lane check it, no shared suite with one provider).
User: tool-mcp, for a server with `auth: "oauth"`.

### `agent.command` (keyed, [command.ts](../packages/contracts/src/command.ts))

One slash command per name (`COMMAND_NAME`: lowercase letters, digits, `-`, `:`):
`{ description, argumentHint?, audience?, agents?, run(conversation, args, ctx, sender?) }`. It runs in the App that holds the
conversation and acts only through contracts. `audience` says who it is for: `"user"`, anyone a
channel admits may type it (it acts only on their space's or their own things: memory-recall's
`/rules`, `/prefs`); `"operator"` (also when absent), the dashboard's, offered in a chat only when the
channel's config names it or allows `"all"`. `agents` names the agents it is for (agents' names,
at least one, each once; absent: every agent's): a menu lists it only in their conversations
(`commandIsFor`), and `runAgentCommand` refuses it in another agent's (`failed`, `/name is not a
command of the agent "<agent>"`), so the dashboard and every channel (through `admitInbound`) refuse it
in one place. `listAgentCommands` gives each command's audience and agents. `sender` is who typed it in a channel (absent for the
operator's dashboard): a command acting for a person (their preferences) refuses without one. `run` resolves with `{ text? }`, a note for whoever ran
it, or `{ prompt }`, a message for the agent its runner dispatches in place of the typed one (a prompt
template's expansion: `admitInbound` with the typed message's id and sender, admin-api as an
operator's message); a thrown `Error` is the reason it failed. `listAgentCommands` and `runAgentCommand` are the
helpers a runner uses (`runAgentCommand` never throws); `commandOf(text, commands)` finds a registered
`/name args` in a chat's message and `allowedCommands(commands, "user" | "all" | names)` cuts them to a
channel's config. Providers: admin-api (`new`, `name`: operator),
runtime-pi (`compact`: operator; `stop`, `status`, `tasks`, `cancel`: user), memory-recall (`rules`, `prefs`: user),
and a project's generated `src/extensions/agents.ts` (agents-folders: one per prompt template's name, user, for the agents that have it, answering `{ prompt }`). Runners: admin-api (the dashboard's "/"), channel-web (`/name` with each
title it sets, so the dashboard lists a web conversation by the chat's title and asks no model of its
own), and the channels that run commands typed in their chats through `admitInbound` (below).

---

## Conversations and inbound

### `conversations.registry` ([conversations.ts](../packages/contracts/src/conversations.ts))

Which runtime conversation a conversation key is in now.

```ts
interface ConversationRegistry {
  resolve(key, agent, { channel, space? }, ctx): Promise<ConversationRef>; // creates on first call, then returns the record
  get(key, ctx): Promise<ConversationRef | undefined>;  // creates nothing
  reset(key, agent, ctx): Promise<ConversationReset | undefined>; // agent: undefined keeps the key's
}
```

- The pointer is a record, never memory. Concurrent first resolves of one key make one conversation.
- A conversation keeps the agent, the channel and the space it was created with: a later resolve's
  change nothing, a reset keeps the channel and the space. `admitInbound` resolves with the message's
  channel and the channel's `space`, admin-api with `dashboard`. Every ref the registry gives has its
  channel, and its space when one was recorded. An empty space is refused.
- `reset` points the key to a new conversation, keeps the old one, and emits `conversation.reset`
  once the pointer is durable. No pointer is ever deleted. `reset(key, agent, ctx)` with an `agent` gives
  the new conversation another agent (`undefined` keeps the key's): what `admitInbound` does when the key's agent is gone (below).

Providers: conversations-kv (on `storage.kv`, both targets), conversations-file (a JSON file, server).
Both use `agent.conversations`, so the runtime starts first.

### The inbound path ([inbound.ts](../packages/contracts/src/inbound.ts))

Not a capability: a function and two pipelines every channel shares. `admitInbound(ctx, message,
{ conversations, runtime, key, space?, commands?, beforeDispatch? })` runs `inbound.normalize`, then `route.resolve`,
then `conversations.resolve(key, agent)`, then `beforeDispatch(conversation)` (awaited: a channel
starts waiting for the run there, or writes the message's files to that conversation's workspace; a
rejection dispatches nothing and is thrown, so the platform delivers the message again, and what it
does must be harmless to repeat), then `runtime.dispatch`, and returns an `InboundOutcome`:
`admitted`, `duplicate`, `halted` (a stage halted), `denied` (the router said deny), `no_route` (no
stage decided) or `command`. With `commands` (the App's `agent.command`, cut by `allowedCommands` to the
channel's config), a message whose text is a registered `/name args` is routed like any other (a
denied sender runs nothing), runs in its conversation with the message's sender (`runAgentCommand`)
and is never dispatched: the outcome is `command`, with the `CommandOutcome` the channel tells the
sender (the type `AdmitOutcome` has it only for callers that may pass `commands`). A command that
answers a prompt is the exception: the prompt is dispatched as the message (its id, sender and images;
`beforeDispatch` first), and the outcome is `admitted` or `duplicate`. A command is not
deduplicated by request id: the channel keeps which messages ran one, or the command is harmless to
repeat. Channels that run them: channel-google-chat, channel-telegram, channel-telegram-webhook (each
once per platform message) and channel-web (once per request id), each with a config `commands`:
`"user"` (the default: the commands whose audience is `"user"`, so no channel names another
component's commands), `"all"`, or names. Spaces given today: channel-google-chat (the chat's own key for each of its threads) and
channel-web (a chat made in a project: the project's `Project.space`, `project:<id>`, or for a project carried over from channel-web's own table `web:<user>:project:<id>`). It throws when a stage changed the message's `id`, `channel` or `conversationId`, or
when a capability fails. Identity is captured before either pipeline runs: mutating the original
object in place or replacing it cannot bypass the check, including the reserved `dashboard:` ids
that channels cannot admit. A dispatch rejected with `AgentUnavailableError` (the conversation's agent
is gone for good: removed, a live agent deleted) is not thrown: the key moves to a new conversation of
the agent routed now and the message goes there, or, when routing names the gone agent, it is
`denied`. The `InboundMessage` is `{ id, channel, conversationId, actor: { id }, text, images? }` (a
field is added, optional, with the component that reads it); its `id` becomes the request id, and its
`images` (`AgentImage`, bounded by whoever builds the message: channel-google-chat's are a message's
photos, 1 MB in all; channel-telegram's a photo; channel-web's, the page's attachments) the request's `images`, as an `inbound.normalize` stage leaves them (it may drop
them). See [pipelines.md](pipelines.md).

**A file a message brings never travels in it** (no `InboundMessage` field): the channel writes it to
the conversation's workspace in `beforeDispatch` and the message's text names its path, or why it was
not read (no `workspace` or `execution`, past a bound, a download that failed). The protocol is one
helper, `@pikit/pi-adapter`'s `collectAttachments` and `writeAttachments` ([attachments.ts](../packages/pi-adapter/src/attachments.ts),
which writes through Pi's `ExecutionEnv`): `attachments/<message id>/<safe name>` (one path segment,
never `..`; two of one name numbered), so a message delivered again writes the same paths; bounds
(files per message, bytes each and in all, images and text put inline) are the channel's policy,
passed in; a write that fails rejects, so nothing is dispatched and the platform delivers the message
again. Channels that write them: channel-google-chat, channel-telegram, channel-telegram-webhook,
channel-web.

Authentication is not here: each channel proves its senders its own way.

### `conversation.describe` (a pipeline, [conversation-describe.ts](../packages/contracts/src/conversation-describe.ts))

Who a conversation is with, as its channel knows it, for an operator. Not a capability: a pipeline
whose value is `{ key, party? }`, to which each channel adds a stage, `describeStage(describer)`:

```ts
interface ConversationDescriber {
  describe(key, ctx): Promise<ConversationParty | undefined>; // undefined: not a key this channel made
}
interface ConversationParty { name?; detail?; ids: { label; value }[]; link?: { label; path }; instance? }
```

- **Why a pipeline:** a keyed capability would make whoever describes (admin-api) depend on every
  channel, and channel-web already depends on admin-api (it runs admin-api's `/name`): a start-order
  cycle. A pipeline orders nobody and needs no provider.
- A stage describes only the keys its channel made (parsing them itself: one component, all its
  instances, `instance` saying which) and leaves every other value, and a `party` an earlier stage
  set, as it is. `describeStage` enforces it, and turns a describer that throws into a value left as
  it is (logged), so a broken channel never stops another's.
- It runs where the conversation is (on Cloudflare the conversation's object, where the channel's
  object half and its `storage.kv` are), and reads only what the channel has: what its platform sent
  with a message, kept in its own storage, or its own accounts. It asks its platform nothing, and says
  nothing secret. A key it made but knows nothing of is described by its ids, never a throw.
- A runner reads it only through `describeConversation(ctx, key)`, which never throws and cleans what
  it gets (`cleanParty`): control and bidirectional-override characters replaced, `name` and `detail`
  cut to `PARTY_LIMITS` (80, 120), at most 4 ids, an id too long or empty left out, a `link` that is
  not a dashboard path (`/...`, never `//`) left out. `channelKindOf(key)` is a key's first segment, for
  a runner that describes a key no stage knew.

Stages: channel-web (the user's name and email, from the accounts; on Cloudflare one call to the
accounts actor; a link to the Web users page, `/channel-web?user=<id>`), channel-telegram and
channel-telegram-webhook (a person's names or a group's title, kept in `storage.kv` from the messages
received), channel-google-chat (a space's name, a direct message's person, kept the same way),
channel-http (the client's conversation id). Runner: admin-api (`ApiConversation.party`, the
dashboard's own conversations described as the operator's, a key no stage knew described by the key).
Suite: `createConversationDescribeConformance` (with `HOSTILE_NAME`), with negative cases: another
channel's key, a key described by an earlier stage, a hostile name.

### `conversations.directory` ([conversation-directory.ts](../packages/contracts/src/conversation-directory.ts), experimental)

Which conversations exist and how every view lists them ([conversation directory](../features/completed/conversation-directory.md)):
one entry per conversation (a key and its runtime conversation) with its channel, agent, space, owner,
one title whoever looks, when it was made and last active, whether a run goes, and its state for everyone;
per viewer, their own state. Views (admin-api's list, channel-web's chats) read it through a `Viewer`
they authenticated; nobody keeps an index of its own.

```ts
type Viewer = { kind: "operator"; id } | { kind: "people"; principals: Principal[] } | { kind: "component"; name };
interface ConversationDirectory {
  list(viewer, { limit?, cursor?, state?: "listed" | "archived" | "hidden" | "deleted", q?, space?, channels?, owned? }, ctx): Promise<Page<DirectoryEntry>>;
  count(viewer, spaces, ctx): Promise<Record<string, number>>;     // what list(viewer, { space }) holds
  access(viewer, { key, conversationId? }, ctx): Promise<DirectoryEntry | undefined>; // undefined: a 404
  rename(viewer, ref, title, ctx); setState(viewer, ref, "listed" | "archived" | "deleted", ctx); // for everyone
  mine(viewer, ref, { hidden?, readUpTo?, name? }, ctx);           // the viewer's own
  title(ref, { text, source: "first" | "model" }, ctx): Promise<void>; // trusted code
}
// DirectoryEntry: key, conversationId, channel, agent, space?, owner?, current, createdAt, lastActivity, busy,
//   title?, titleSource?, state, stateAt?, stateBy?, mine?: { hidden, hiddenAt?, readAt?, name?, unread }, role, may
```

- **Recorded, never added**: the provider records from the runtime's events in each conversation's App
  (`agent.dispatched` with its sender, `agent.started`, `agent.settled`, `agent.failed`,
  `conversation.reset`), the place read from `conversations.registry` (the owner with the key's first
  resolve), and a backfill from `agent.observe`. Updates are field-wise idempotent (late or repeated: no
  change); a restart loses nothing.
- **Who sees** (`parseViewer` first, `invalid` otherwise): operators and components everything; a person
  (1 to 20 principals, never `dashboard` or `delegate`) a conversation that is its key's current one, not
  delegated, not deleted, with activity people see, and theirs: `owner` among their principals or a space a
  `conversation.audience` grant names (a list within each stage's list bound, `access` and every act
  checked fresh). What a viewer may not see is `not_found`, as what does not exist.
- **Two orders**: an operator's request (`dashboard:`) and a run only those took are operators' activity
  only: never people's order, unread, unarchive or unhide. Lists are newest first, then key, then
  conversation id (`compareDirectoryOrder`, by code point), paged by a keyset cursor (`directoryCursor`,
  `invalid_cursor` otherwise); a list holds only conversations with activity its viewer sees.
- **One title**: `first` < `model` < `rename` (`titleApplies`), every one `cleanTitle`'d (one line, at most
  `TITLE_MAX`, 60); a viewer's own name is theirs alone.
- **Per viewer** (`viewerKey`; components none): hide, a name, a read mark (forward only, never past now);
  hidden until activity the viewer sees comes after; `unread` counts others' activity after the mark
  (an agent's answer too, one's own never), at most `UNREAD_MAX` (99).
- **For everyone** (`may`, `permissionsOf`): operators, components and the owner rename, archive and
  delete; the space's owner (a project's) renames and archives, never deletes; a member none
  (`forbidden`). An archived conversation is listed again with activity people see; a deleted one stays
  deleted. Deleting a key's current conversation resets the key first (`conversations.registry.reset`), so
  the platform's next message starts a new conversation; operators may set it back. Each conversation
  is in one bucket per viewer (`listStateOf`); people asking for `deleted` are `forbidden`.
- **Bounds**: pages 1 to `DIRECTORY_PAGE_MAX` (100, default 50), `q` at most `DIRECTORY_SEARCH_MAX` (200,
  literal text over the title, the viewer's name, operators' also the key; `likePattern` for SQL), `count`
  of 1 to `DIRECTORY_COUNT_MAX` (100) spaces, past `AUDIENCE_MAX` (2,000) grants `limit`.
  `DirectoryError` codes `not_found`, `forbidden`, `invalid`, `invalid_cursor`, `limit`.

Provider: conversations-directory (both targets; on Cloudflare the actor `conversations-directory:index`,
each conversation's updates flushed from its object's outbox off the message's path), installed by the
dashboard's defaults. Users: admin-api (the operators' list), channel-web (a person's chats, a project's),
channel-google-chat (its first message's title). Suite: `createConversationDirectoryConformance`: the fixture drives a
conversation as the runtime would (a message with its sender and place, a run, a reset) through the
provider's real recorder, the suite's own audience stage says who belongs where; cases for order and
paging, the viewer filter, another's conversation by key or id, delegated and operator-only
conversations, a removed member, who acts for everyone, titles, per-viewer state, hide and archive
ending with activity, delete resetting the key, unread, search wildcards, filters and count, an audience
that fails closed, late updates (`replay`) and a restart. `createMemoryDirectory` (`@pikit/contracts/testing`)
passes it, and the suite's tests check each guarantee against a broken double; conversations-directory
passes it on a server and in the workerd lane.

### `conversation.audience` (a pipeline, [conversation-audience.ts](../packages/contracts/src/conversation-audience.ts))

Who belongs to which space, for the directory's people viewers. A pipeline, for the reason
`conversation.describe` is one: a keyed capability would make the directory depend on every membership
provider, and one may use the directory itself. Its value is `{ principals, space?, grants }` (`space`
given: check that one now; absent: every space, for a list); a grant is `{ space, role: "member" | "owner",
source }`.

- **Fail closed**: a provider's stage is `audienceStage(source, provider)`: it appends only grants of its
  own source (another source's, a malformed one, or one of another space than the one checked dropped,
  logged), never touches an earlier stage's, and a provider that throws grants nothing. The runner reads
  it only through `audienceGrants(ctx, principals, space?)`: a halt or a throw gives `[]`, duplicates
  dropped, past `AUDIENCE_MAX` a `DirectoryError` `limit` (never a silent cut).
- A project is made from scratch, never adopted (the operator's decision of 2026-11-19): its grant names
  only its own space (`project:<id>`), so a Google Chat conversation is seen only through its platform's
  membership, downstream's rooms stage.

Stages: projects-sql (its projects' own spaces). Runner: conversations-directory (in the calling App: the
Worker on Cloudflare). Suite:
`createConversationAudienceConformance`: a member's and an owner's grant for a list and fresh, a stranger
none, a removed membership none at once, the stage's grants all its own source with an earlier stage's
kept, a fresh check of one space naming only it, a failing provider granting nothing.

---

## Delivery

### `agent.submissions` ([submissions.ts](../packages/contracts/src/submissions.ts))

What became of each admitted message, read from the runtime, which is its only writer.

```ts
interface AgentSubmissions {
  pending(ctx): Promise<PendingConversation[]>;                 // conversations holding unanswered requests
  get(conversation, requestId, ctx): Promise<SubmissionStatus | undefined>;
  readonly answers: Feed<RunSettlement>;                         // every run's end, in commit order
}
```

`RunSettlement` is an `AgentResult` without `messages` and `usage` (its `text` and `parts` are its answer). A message the runtime gives up on
is settled `failed` with `error.code: "abandoned"`. runtime-pi keeps `answers` in `runtime_pi_answers`
(`packages/pi-adapter/src/answers.ts`), appended once per run before `agent.settled`/`agent.failed`,
kept `keepSettledDays` (7). Suites: `createSubmissionsConformance` (on the memory double and on
runtime-pi over storage-sqlite and storage-do; a settlement keeps the run's kind, text, error and
parts, a completed run's parts given by a tool on runtime-pi), `createFeedConformance` for `answers`.

### `Feed<T>` ([feed.ts](../packages/contracts/src/feed.ts))

`read(after, limit)` returns `{ items: [{ cursor, fact }], gap }`. Facts in commit order; reading
changes nothing; a reader that saved a cursor misses nothing after it. `gap` says facts after the
cursor were pruned. Suite: `createFeedConformance`.

### `outbound.queue` ([outbound.ts](../packages/contracts/src/outbound.ts))

Stores an answer before sending it, and delivers it.

```ts
interface OutboundQueue {
  enqueue(message: OutboundMessage): Promise<void>;    // { idempotencyKey, channel, conversationKey, text, parts? }
  attach(channel, transport: ChannelTransport): void;  // a channel hands its transport while it runs
  detach(channel, signal?): Promise<void>;
  readonly receipts: Feed<DeliveryReceipt>;           // every piece that settled
  pending(page): Promise<Page<PendingPiece>>;         // what is not settled yet, never its text
}
```

- The same `idempotencyKey` enqueued twice is stored once. Each conversation's pieces go in order.
- A message is cut by `messagePieces` with its channel's transport ([Parts](#parts)): the parts it does
  not draw folded into the text before the split, the ones it draws stored and sent with the last piece.
- At-least-once: a piece whose send may have reached the platform goes again with
  `possibleDuplicate`.
- A piece is abandoned at the provider's maximum age whatever the reason, also when its channel
  never attaches a transport again (the channel was removed): nothing stays open for good.
- Events `outbound.delivered` and `outbound.abandoned` are notices (log-events logs them);
  `receipts` is the record.
- Transports attach rather than being a keyed capability, which would be a cycle (the queue would use
  the channels, the channels the queue).
- Not only a run's answer: tool-notify enqueues an agent's message to a chat the operator named, in
  that chat's actor, under `answerKey(conversation, "tool-notify:" + callId)`.

A **`ChannelTransport`** is the channel's: `{ idempotent, draws?, split(text), send(piece, signal) }`;
`draws` lists the kinds of part it draws, which `send` receives on a message's last piece
(`OutboundPiece.parts`). A failed
send throws `DeliveryError(kind)`: `transient`, `rate_limited` (with `retryAfterMs`, not counted as a
failure) or `permanent`, with `maybeSent`. `answerKey(conversation, requestId)` is
`${conversationId}:${requestId}`, and piece keys are `${key}#${index}`.

Provider: outbound-durable (on `storage.sqlite` and `wakeups`; gives up on `permanent` or after 24 h).
Suite: `createOutboundQueueConformance`, and the convergence suite.

### Parts ([parts.ts](../packages/contracts/src/parts.ts))

What an answer carries besides its markdown text, for a channel to draw its platform's way (a
question as buttons). A kind of part is declared by the component that introduces it, by declaration
merging on `AppMessageParts`; the core declares none. A kind shared by components that must not
know each other is vocabulary, declared in the contracts: `question` ([question.ts](../packages/contracts/src/question.ts),
below). `MessagePart` is
`{ type, fallback }` and the kind's fields. Every part has a `fallback` text; `partProblem(part)` is the
one check of that shape (runtime-pi's `withParts` and `dispatch` use it). A run's parts come from its
tools and from the messages it took (`AgentRequest.parts`, above). A transport draws the
kinds in its `draws`; every other part is folded into the text as its fallback, after the text, a
paragraph each, before the split, and the drawn ones go with the last piece. `messagePieces(transport,
{ text, parts })` is the one place that does it (answer delivery's direct path and outbound-durable call
it); a channel that answers in its response folds with `foldParts` (channel-http). channel-google-chat's
transport draws `question` (`draws: ["question"]`); every other transport sends its fallback. What a platform draws
from markdown (tables, images) is its transport's, not a part. Tests: `parts.test.ts`, the
`outbound.queue` suite, and the channel suite (a part no channel draws reaches its sender as its
fallback, also in an answer of the part alone; a part of each kind the transport draws, which the
fixture gives in `drawnParts`, reaches the platform drawn, `ReceivedPiece.drawn`, never dropped:
channel-google-chat's question).

### The `question` part ([question.ts](../packages/contracts/src/question.ts))

A question the agent asks the person it talks to: `{ type: "question", fallback, id, title,
description?, fields }`, each field `{ kind, name, label, required?, options? }` of kind `confirm`,
`select`, `multiselect` (with `options: { value, label }[]`), `text` or `date`. Declared in the
contracts, not by a component: the tool that asks (`tool-ask-user`) and the channels that draw it
must not know each other (features/approvals.md); the core declares no kind. Its protocol is here,
once: `QUESTION_FIELD_NAME` (a field name's pattern, which an asker's schema states), `questionProblem` (the one check), `questionPart` (a question with its fallback, which lists the
fields, their options and says to reply in text), `answerProblem` (an answer checked against its
question) and `answerText` (the answer said in words, `Answer to "<title>" (question <id>):` and each field's value, the text of
the message that brings it back). No field of `InboundMessage` carries an answer: what the model reads
is its text, the same whether a button was clicked or the fallback answered in a message. How it is
drawn and who may answer are the channel's: channel-google-chat draws one `confirm` or `select` field
as buttons and anything else as a dialog's form, and takes the first answer of anyone it admits in the
question's conversation, once, and none once that conversation was reset. Producer: tool-ask-user
(`ask_user`), whose model is told the outcome only (a form or its own words, later, as a new message),
never how a channel draws it. Tests: `question.test.ts`, tool-ask-user's and channel-google-chat's.

### `startAnswerDelivery` ([delivery.ts](../packages/contracts/src/delivery.ts))

Not a capability: the outbound protocol every chat channel calls in `start`. The channel passes
`name`, `answers` (the feed), `store` (its `storage.kv` namespace), `transports`, `route(key)`, `text
(answer)`, `queue?`, `wakeups?` and a `DeliveryPolicy` (`retryMs`, `blockedAfter`, `window`,
`piecesPerRun`, `sendTimeoutMs`). It returns `{ wake(ctx), stop(signal) }`. What it guarantees: a
cursor (`answers-cursor`) per channel, one lane per conversation, retries, idempotency keys, and a
dashboard-only run never sent to a chat. An answer is the channel's `text(answer)` and a completed
run's `parts`, cut by `messagePieces` on both paths (the queue cuts it the same way); one with parts
and no text is still delivered, one with neither is passed over: `answerContent(run, said)` is that
rule, exported so a channel that acts on "nothing to send" (channel-google-chat deletes its
placeholder) decides it as delivery does. Its header states the direct and queued guarantees and what
survives a crash at each step. See [message-flow.md](message-flow.md). The dashboard's request ids
start with `DASHBOARD_REQUEST_PREFIX` (`dashboard:`).

---

## Storage

### `storage.sql` ([storage.ts](../packages/contracts/src/storage.ts))

```ts
interface SqlDatabase {
  query(sql, params?): Promise<SqlRow[]>;
  run(sql, params?): Promise<{ changes: number }>;
  transaction<T>(work: (tx) => Promise<T>): Promise<T>;   // statements only: no network, no timer
}
```

Async, bound `?` parameters, one database per App, each component owns tables prefixed with its name
(`-` as `_`; `registry validate` checks the names its shipped files create) and creates them in
`start`. The dialect is the subset SQLite and Postgres share; no promise of SQLite's rowids or
`AUTOINCREMENT`. A provider passing this suite alone cannot serve pi-durable or the outbox.
Providers: storage-sqlite (a file, server), storage-do (the Durable Object's SQLite). Suite:
`createSqlDatabaseConformance`.

### `storage.sqlite` ([storage.ts](../packages/contracts/src/storage.ts))

The same `SqlDatabase` API, transaction and persistence guarantees, with SQLite's dialect: generated
`INTEGER PRIMARY KEY` rowids, `AUTOINCREMENT` that never reuses committed ids, upserts and `RETURNING`.
`runtime-pi` and `outbound-durable` require this narrower capability, so composition rejects a
portable-only SQL provider before either starts. pi-durable's tables are runtime-pi's, prefixed
`runtime_pi_` like any component's; the prefix is fixed, so one runtime per database. Its facade
remains in the Pi adapter; no runtime types enter this contract.

Both storage-sqlite and storage-do provide the portable and SQLite capabilities over the same
database. Suite: `createSqliteDatabaseConformance` (the SQL guarantees plus native-dialect cases),
run on both providers, including real workerd for storage-do. A deliberately broken fixture that
reuses pruned ids proves the sequence case detects the missing guarantee.

### `storage.kv`

`namespace(name)` returns a `KeyValueStore`: `get`, `set`, `setIfAbsent` (exactly one concurrent
writer wins), `delete`. Values are JSON and copied; each call is atomic on its own, with no
transaction across calls. A component opens the namespace named after it (`registry validate` checks it). Provider: storage-kv-sql
(on `storage.sql`). Suite: `createKeyValueConformance`; double: `createMemoryKeyValueStorage`.

### `storage.blob` ([blob.ts](../packages/contracts/src/blob.ts))

```ts
interface BlobStorage {
  readonly maxBytes: number;                 // at least BLOB_MIN_MAX_BYTES (25 MiB): put and get, whole
  readonly maxStreamBytes: number;           // at least maxBytes: putStream
  namespace(name: string): BlobStore;        // a component opens the one named after it
}
interface BlobStore {
  put(key, bytes: Uint8Array, options?: { contentType? }): Promise<void>;
  get(key): Promise<{ bytes: Uint8Array; contentType? } | undefined>;
  putStream(key, body: AsyncIterable<Uint8Array>, options?: { contentType?; sha256? }): Promise<{ size; sha256 }>;
  getStream(key): Promise<{ body: ReadableStream<Uint8Array>; size; contentType? } | undefined>;
  delete(key): Promise<void>;
  list(prefix, options?: { cursor?; limit? }): Promise<{ entries: { key; size }[]; cursor? }>;
}
```

Files a component keeps by key, too large for a row of `storage.sql` or a value of `storage.kv`.
Keys are 1 to 512 characters of `A-Z a-z 0-9 ! - _ . * ' ( ) /` with no empty, `.` or `..` segment
(what every bucket and file system takes as it is), case-sensitive, and `a` and `a/b` are two values;
a namespace's name is 1 to 100 characters of `a-z 0-9 - _ .`. Anything else is refused
(`BlobKeyError`) before anything is read or written; so are a value that is not a `Uint8Array`, a
content type that is not 1 to 255 printable ASCII characters with no space at either end, and a value
over `maxBytes` (`BlobTooLargeError`). `put` replaces a value whole (old bytes or new, never a mix) and
copies its bytes when called; `get` returns a copy and the content type as it was put. `list` gives the
keys starting with a prefix in code-unit order, at most `limit` (1 to 1000, default 1000) a page, with
a cursor when there may be more; a page may hold fewer, even none. `put` and `get` hold a value whole
(a `get` of one larger than `maxBytes` is refused); larger values stream: `putStream` takes what an
async iterable yields (a `ReadableStream`, a file's stream), each chunk copied, up to
`maxStreamBytes`, and replaces the value only once all of it arrived and was checked: a body that
fails partway, is too large (`BlobTooLargeError`) or has another SHA-256 than the `sha256` given
(`BlobChecksumError`) leaves the key as it was, nothing partial visible; it resolves with the size and
SHA-256 stored. `getStream` gives one value whole as a stream, with its size. Every provider checks
with the same helpers (`checkBlobNamespace`, `checkBlobPut`, `checkBlobPutStream`, `checkBlobKey`,
`blobListLimit`) and reads a stream through `blobStreamChunks` (copy, count, hash with
`createBlobHash` or a faster one, refuse). A format several components share names its own namespace:
`workspace-snapshots` ([workspace snapshots](../features/workspace-snapshots.md): `snapshotId`,
`snapshotArchiveKey`, `parseSnapshotManifest`, and for an archive made in a container or a VM its
entries checked as they stream, `checkSnapshotArchive`, `putSnapshotArchive`, `readSnapshotArchive`, in
`@pikit/contracts`, every backend's one implementation; the server's directories in
`@pikit/contracts/snapshots`, server only).

Providers: storage-blob-fs (a directory, one per namespace, atomic rename, server) and
storage-blob-s3 (any S3-compatible bucket over `fetch` and SigV4, a namespace a key prefix, streams
as multipart uploads aborted on failure; server and durable, the suite run in workerd too). Suite:
`createBlobConformance` (bytes, copies, replace, concurrent puts, delete, case and nesting, long keys,
refused input, namespaces one of whose names starts another's, order, paging, `maxBytes` and one byte
more, restarts; streams: chunks of any shape, one larger than `maxBytes` refused whole and streamed
back, one that fails partway, one with another SHA-256, one of `maxStreamBytes` + 1), each of its
guarantees checked against a broken double; double: `createMemoryBlobStorage` (configure a fixture's
`maxStreamBytes` with `BLOB_CONFORMANCE_STREAM_BYTES`).

---

## Actors and time

### `actor.mailbox` and `actor.inbox` ([actor.ts](../packages/contracts/src/actor.ts), C2)

How a component reaches the actor that owns a key without knowing where it runs.

```ts
interface ActorMailbox {
  send(key, type, message: JsonValue, ctx): Promise<void>;        // resolves once the actor holds it durably
  call(key, type, message: JsonValue, ctx): Promise<JsonValue>;   // asks for an answer
  stream(key, type, message: JsonValue, ctx): Promise<AsyncIterable<JsonValue>>; // asks for answers as they come
}
interface ActorInbox {
  readonly scope: "all" | "one";                                  // whose actor this App is: every key's, or one key's
  handle(type, (key, message, ctx) => Promise<void>): void;       // in start; one handler per type
  answer(type, (key, message, ctx) => Promise<JsonValue>): void;
  answerStream(type, (key, message, ctx) => Promise<AsyncIterable<JsonValue>>): void;
}
```

- `send` rejects when no handler is registered for the type, the key is empty, the message is not
  JSON, the handler rejects, the actor is unreachable, or `ctx` is cancelled. A channel that gets a
  rejection does not acknowledge its platform. Delivery is at-least-once; handlers recognise repeats.
- `call` is neither retried nor deduplicated. It rejects with `ActorCallError` whose `code` is
  `invalid`, `no_handler`, `cancelled`, `unreachable`, `failed`, or the handler's own.
- `stream` is refused as `call` is, before its first value. Then it yields a JSON copy of each value
  in order, read only as the caller reads, and ends with the handler's stream, or throws an
  `ActorCallError`: the stream's own code (`failed` for any other error or a value that is not JSON),
  `unreachable` (the actor's App stopped, its object was evicted), `cancelled`. Closing it, or
  cancelling `ctx`, closes the handler's stream and cancels its context. On Cloudflare an open stream
  keeps its object in memory: callers close the ones nobody reads.
- Handlers are registered by method, not provided as a keyed capability: otherwise the mailbox would
  depend on every handler's component, a cycle through the runtime and `wakeups`.
- `scope` is what a component whose state every key shares reads instead of the target (K1): with
  `"one"` that state is another actor's, reached through `actor.mailbox` (settings-store's settings
  object, conversations-directory's index). The suite checks it against where the messages were handled.
- `answerCall` and `callResult` carry a call's outcome across an RPC, for providers; `answerStream`
  and `streamResult` a stream's (a byte stream of JSON frames, one per line, with beats while the
  actor waits when its provider asks for them: an RPC stream notices a caller gone only when it writes).

Providers: mailbox-local (server: the App itself is every key's actor, `scope` `"all"`), actors-do
(an RPC to the Durable Object `idFromName(key)`; the object's own key is a local call; `scope` `"one"`). Types in use:
`telegram.update`, `telegram.stranger` (channel-telegram-webhook), and admin-api's `admin-api.*`
messages, calls and its one stream (`admin-api.live`). Suite: `createMailboxConformance`; double: `createMemoryMailbox`.

### `wakeups` ([wakeups.ts](../packages/contracts/src/wakeups.ts), C3, C4)

```ts
interface Wakeups {
  handle(name, handler: (ctx) => Promise<void>): void;   // in start; one owner per name
  at(name, time, ctx): Promise<void>;                     // replaces the name's request
  cancel(name, ctx): Promise<void>;
}
```

A request carries only a time; the handler reads what to do from its own state. Never early, maybe
late, at least once, one run per name at a time, a request made during a run stands after it, a
rejected handler runs again with backoff and never gives up. A request may come before its handler.
The handler's `ctx` is cancelled at the provider's slice deadline or when the App stops: it stops at a
consistent point, asks again, and resolves.

Providers: wakeups-timers (in-process timers, server; requests do not survive a restart, so a
component asks again at start), actors-do (rows in the object's SQL over its one alarm,
run in slices of `sliceMs`, 60 s by default). Names in use: `runtime-pi.drive`, `outbound-durable`,
`channel-telegram-webhook.answers`, `channel-telegram-webhook.typing`. Suite:
`createWakeupsConformance`; double: `createMemoryWakeups`.

### `WORKERS_HOST` ([cloudflare.ts](../packages/contracts/src/cloudflare.ts), C5)

A context key in `@pikit/contracts/cloudflare`, not a capability. deployment-cloudflare's entrypoints
put `{ env, origin?, object? }` on each App's start context; `object` has `id`, `storage`,
`onAlarm(handler)`, `onDeliver(handler)`, `onCall(handler)` and `onStream(handler)`. Only Cloudflare components read it
(storage-do, secrets-workers, actors-do, runtime-pi, channel-telegram-webhook's Worker
half). Its types are structural: no `cloudflare:*` import. Its test helper, `withWorkersHost` (a
component gets the host in its start context, as from the entrypoint), is in
`@pikit/contracts/cloudflare/testing`, apart from the neutral suites.

---

## HTTP and admin

### `http.route` (keyed, [http.ts](../packages/contracts/src/http.ts))

One fetch handler `(request, ctx) => Response` per key `"METHOD /path"`. Segments are literal or
`:param`; a last `*` makes a prefix (`GET /admin/*`). The most specific key wins: literal, then with
parameters, then the longest prefix. A server guarantees: the request as sent but one header,
`x-pikit-client-address` (`CLIENT_ADDRESS_HEADER`), which is the server's: the client's address as the
server saw it (server-bun: the socket's peer; the Worker: `cf-connecting-ip`), absent when it cannot
tell, a client's copy always dropped (`withClientAddress`, applied by every server); the response unchanged,
a context per request (cancelled when the client goes or the server stops), a thrown handler as a
`500` that reveals nothing, `404` for no match, and refuses to start on a key it cannot serve. Its own
routes (`/health`) come first. `parseHttpRouteKey`, `matchesHttpRoute` and `compareHttpRoutes` are
the shared grammar. Behind a proxy the address is the proxy's: a route that trusts a proxy's header
says so in its own config (channel-web's `trustedProxyHeaders`).

Servers (users): server-bun on a server, deployment-cloudflare's Worker host on Cloudflare. Routes:
channel-http (`POST /v1/messages`, `GET /v1/conversations/:id/messages/:messageId`, `POST
/v1/conversations/:id/reset`), channel-telegram-webhook's Worker half (`POST /telegram`, `POST
/telegram/<name>`, `GET /telegram/setup`), admin-api (`/admin/api/*`, `GET /admin/*`),
health-registry (`GET /admin/api/health-registry`), and the dashboard routes of admin-proposals,
repo-github-app and settings-store. Suite: `createHttpRouteConformance`, run by
server-bun and deployment-cloudflare.

### `admin.auth` ([admin.ts](../packages/contracts/src/admin.ts))

`verify(request, ctx): Promise<Operator | undefined>`, and optional `sessions` (`open(request, ctx)`
returning `{ operator, cookie }`, `close(request)`). Closed by default; a provider that could verify
nobody fails the start; the credential never leaks; `verify` never consumes the body. A request
authenticated by a session cookie must carry `x-pikit-admin` (`ADMIN_CLIENT_HEADER`) to change
anything. Provider: admin-auth-token (a bearer `PIKIT_ADMIN_TOKEN` from `secrets`, signed 12 h
cookies). Suite: `createAdminAuthConformance`.

### `agent.observe` ([observe.ts](../packages/contracts/src/observe.ts))

Read-only, for a reader the consumer authorized for that conversation: an operator (`admin.auth`,
admin-api), or a channel's user for their own conversation (channel-web, by its key); a consumer
that shows it to someone who is not an operator projects what that person may see (channel-web's
live view: the answer's text and the tools' names, nothing else). `conversations(page)`,
`conversation(id)`, `transcript(id, page)` (newest
first), `watch(id)`, `usage(id)`. It runs in the App that runs the runtime: on Cloudflare it sees only that
object's conversations.

A `TranscriptEntry` is `{ id, kind, messages }`, and, on every entry that placed a request's input,
`requestId` (that request's `AgentRequest.requestId`) and `sender` (its `AgentRequest.sender`, when it
had one), in the transcript and in `entries` events alike; no other entry (an answer, a tool's result,
bookkeeping) has either, and a `sender` never comes without a `requestId`. A reader attributes a message
by them, never by its text: the dashboard marks an operator's follow-up (`isDashboardRequest`) and a
scheduled message (`scheduler:`) in another channel's conversation. The suite checks both, live and
paged: a provider that drops them, puts them on other entries or invents a sender fails it.

`watch(id)` is the conversation live, as state: an async iterable of `ObservedEvent`s, until `ctx` is
cancelled or the runtime closes (`break` releases it; an unknown id rejects; it throws when the
runtime fails under it).

| Event | What |
|---|---|
| `live` | `ops` over the last `ObservedLive`; the first event is one, `[["r", value]]`, the whole of it |
| `entries` | the entries the transcript gained, oldest first, before the `live` change that ends the answer they hold |
| `usage` | what the conversation cost changed: read `usage(id)` again |
| `transcript` | the transcript changed beyond the `entries` events (some went past unsent, a compaction): read it again |

`ObservedLive` is what a live view shows: `busy`; `requests`, the request ids of the run's inputs
(absent while idle; empty for a run no request started, and once a run has answered and only finishes
its own work); `partial`, the answer being written; `tools`,
the current round's calls (`callId`, `name`, `status` `pending`, `running` or `done`, `output` as far as
the runtime keeps it); `failure`, why the newest run ended without an answer (`reason`, `detail`),
until a run starts again. The ops are [json-ops.ts](../packages/contracts/src/json-ops.ts)'s, the subset
of Chord's delta ops a JSON value needs: `["r", value]` (the whole value, the only op on the root),
`["s", path, value]` (a member set), `["d", path]` (an object's member removed), `["a", path, text]`
(text appended), `["t", path, count]` (a string's first characters dropped: a bounded output),
`["p", path, start, deleteCount, items]` (an array spliced), a path being the keys and indexes from the
root; a streamed answer costs its new text. Changes are folded, never lost (SPEC K3): a consumer that
falls behind gets the newest state, as ops or a new `["r", value]`, and a `transcript` event when
entries went past without their own. A view applies the ops in order to the first value with
`applyOps(value, ops)` and never counts events; `diffOps(before, after)` makes the ops that turn one
value into the other, for a provider whose runtime does not give them. Both are pure: `applyOps`
never mutates its input and copies only the containers on a changed path (the rest keeps its identity,
for a view that compares by it), and throws on an op whose path leads nowhere.

Pages are `Page<T>` (`{ items, next? }`) asked for with a `PageRequest`
(`{ limit?, cursor? }`), both in [page.ts](../packages/contracts/src/page.ts): a view of now, not a
feed (`outbound.queue`'s `pending` pages the same way). Provider: runtime-pi (`createObserver` in the
adapter). Suite:
`createAgentObserveConformance` (in the adapter's tests and workerd): it reads a watch as a view
does, folding every `live` op, and needs a `streaming` agent in its fixture (one whose answers take a
second or more to write) to see a partial grow.

`TranscriptEntry.messages` and `ObservedLive.partial` are Pi's runtime JSON (pi-ai's `Message` and
`AssistantMessage`), not an engine-independent wire format; the rest of `ObservedLive` is the
contract's own shape, which runtime-pi reads from pi-durable's state (Pi 1.5.0 removed the event
stream, `watchEvents`, that the live part forwarded before). Consumers intentionally understand
it; import isolation alone does not absorb a Pi schema change. The workerd admin-api integration
folds real Pi output, as admin-api streams it, through the dashboard's consumer, checks partial
text, and compares the announced entries with the persisted transcript. It covers that
producer/consumer boundary, not every shape or browser rendering.

---

## Models

- **`model.provider`** (keyed, `@pikit/pi-adapter`): one pi-ai `Provider` per id; agents name models
  as `provider/modelId`. Every pi-ai provider is a subpath `@pikit/pi-adapter/providers/<id>`.
  Providers: provider-anthropic, provider-openai, provider-openrouter, provider-openai-compatible, provider-faux
  (scripted models for tests), and provider-failover (`failover/<chain>`: a chain of the other
  providers' models, a request moving to the next model when one fails before it answers; and its `accounts`, more
  accounts of an installed provider, each under an id and with a credential of its own). `modelProviders` in
  `component.json` lists their keys (an account's id is config, not listed).
- **`model.credentials`** (`@pikit/pi-adapter`): pi-ai's `CredentialStore`, per provider id; pi-ai
  writes refreshed OAuth tokens back. Without it, providers read their environment variables (through
  `secrets` first, if installed). Providers: credentials-file (server), credentials-do (durable: one
  object holds them; `modify` runs under its lock, so a token is refreshed once for every
  conversation; `pikit configure --login` uploads a login to its operator route,
  `PUT /admin/api/<store>/<provider>`, listed by `GET /admin/api/<store>`). A provider of it uses no
  `model.provider` (provider-failover provides one and uses this: a cycle).
- **`model.complete`** ([model.ts](../packages/contracts/src/model.ts)): `complete({ model, system?,
  prompt, maxTokens? }, ctx): Promise<string>`. One text from one of the App's models: no
  conversation, no tools, not counted in any conversation's usage. Refuses a model none of the
  providers has. Provider: runtime-pi. Users: admin-api and channel-web (titles).

## Execution

All three are pi-durable's `ExecutionEnv` (files and a shell), in `@pikit/pi-adapter`.

- **`execution`**: the filesystem the agent's file tools work on. `flushFile` persists file content;
  `flushDir` persists a directory's entries and returns `not_directory` for a regular file.
  Its `exec` may answer `shell_unavailable`.
- **`execution.shell`**: the same, provided only when `exec` really runs commands. `tool-bash`
  requires it.
- **`workspace`**: `resolve(conversation, ctx): Promise<{ env }>`, each conversation's environment,
  resolved per tool call. Without it, tools work on `execution`.

Providers: execution-local (server: the machine's filesystem and shell), execution-do (Cloudflare:
files in the object's SQL, a simulated shell with `git`, `curl`, `node` as host commands, C7),
workspace-local (server: one directory per chat and agent by default, the chat `originOf(ref).key`; or
per agent, or per channel of each agent from `ConversationRef.channel`, inside `execution`),
execution-gondolin (server: all three, a Linux micro-VM per chat and agent keyed by
`originOf(ref).key` and `ConversationRef.agent`, so a reset and a same-agent delegated child share it,
or per agent for every chat with `workspace: "agent"`; a machine profile per agent, its files on the
host), execution-remote (both targets: all three in a sandbox of a host running execution-serve, over
HTTP; a sandbox per Durable Object and agent, or per chat key and agent on a server, the agent sent as
`Pikit-Agent`; its own protocol, `protocol.ts`, copied identically in both). Suites:
`createDurableExecutionConformance` (`@pikit/pi-adapter/execution/testing`),
`createWorkspaceConformance` (`@pikit/pi-adapter/testing/neutral`), and for a shell with `git`,
`createWorkspaceGitConformance` (`@pikit/pi-adapter/execution/testing`): the steward's steps
(`clone`, `checkout -b`, `status`, `diff`, `add`, `commit -m`, `log`, `push origin <branch>`) through
the shell against a remote, with real git's meaning, and given the remote's credential, that it
appears nowhere the agent can read (every durable provider's rule, SPEC C7). Run by execution-local
(real git, a bare repository), execution-do (its own git, a fake GitHub) and execution-gondolin (real
git in real VMs, against proposals-local through `serve`).

## Platform

### `secrets` ([secrets.ts](../packages/contracts/src/secrets.ts))

`get(name): Promise<string | undefined>`; an empty value is not set. A secret never appears in config,
`describe()`, a log line or a transcript. Providers: secrets-env (the process environment), secrets-
cloudflare (the Worker's `env`). Suite: `createSecretStoreConformance`.

### `settings` ([settings.ts](../packages/contracts/src/settings.ts))

Values an operator changes live from the dashboard, read when used (SPEC §6, "What changes live is
data"; [features/settings.md](../features/settings.md)). The contract is what a component sees:

```ts
interface Settings {
  declare(component, schema, defaults): void;        // in start, once per App
  get<T>(component, ctx): Promise<T>;                 // the stored value over the defaults, valid
}
```

- Config or setting, never both: config is deployed and read at start, a setting is changed by an
  operator and read when used (its default may come from config).
- A setting is never a secret, only a secret's name (`tokenSecret: "GITHUB_TOKEN"`). A provider holds
  every component to it with two shared checks: `declare` refuses a schema whose secret-named string
  (`apiKey`, `token`, `password`...) is free (`secretSettingProblem`: it must have
  `pattern: SECRET_NAME_PATTERN`) and defaults holding a credential; an operator's change holding one
  (a known shape, whole or as a word: `sk-...`, `ghp_...`, a bot token, a JWT) is refused
  (`credentialSettingProblem`). Neither refusal, nor any log line, echoes the value; the suite checks
  both.
- `declare` takes a JSON Schema of an object (TypeBox's `Type.Object`) and defaults it must accept;
  it throws otherwise, and on a second declaration.
- `get` answers a copy: each top-level key the operator stored over its default; a stored key the
  schema no longer accepts is left out, its default used, and logged. An undeclared component is
  `SettingsError` (`unknown_component`); any other rejection is the store's, and a consumer keeps
  what it read last, or its config.
- An operator's change applies to the next `get` of every App within the provider's bound (a second
  on Cloudflare), and outlives a restart.
- How an operator changes them is the provider's own surface, not the contract's: settings-store's
  dashboard routes and Settings section (`SettingsStore`: `set`, `sections`, `invalid_value`).

Provider: settings-store (on `storage.sql`; on Cloudflare the values are one object's,
`settings-store:settings`, which every App reaches through `actor.mailbox`). Users: agents-live (its agents), router-basic, router-rules, runtime-pi (an agent's
overrides), repo-github-token (the repository). Each declares and reads only its own component's
settings, and its dashboard section edits only those (`pikit registry validate` enforces it). Suite: `createSettingsConformance`, whose fixture changes
values as an operator would (`operate`).

### `repo.github` ([github.ts](../packages/contracts/src/github.ts))

The project's own repository on GitHub and a token for it: what self-improvement needs (SPEC §6).

```ts
interface GitHubAccess {
  repository(ctx): Promise<string | undefined>;   // "owner/name", the connected one
  token(ctx): Promise<string>;                     // for it; GitHubNotConnectedError while none is
}
```

- `repository` is read when asked: connecting, choosing another or disconnecting applies to the next
  call of every App (within the provider's bound, a second).
- `token` lasts at least `GITHUB_TOKEN_MIN_LIFE_MS` (5 minutes) when it resolves, and GitHub accepts it
  for that repository; it may be answered again while it lasts. While nothing is connected it rejects
  with `GitHubNotConnectedError` (`code: "not_connected"`, `isGitHubNotConnected`), saying how to
  connect. A token is never logged, stored or put in an error.

Providers, interchangeable: repo-github-app (Cloudflare: a GitHub App the operator creates and installs
from the dashboard; installation tokens minted with the App's JWT, its key sealed with a key derived
from the admin token) and repo-github-token (both targets: a `GITHUB_TOKEN` secret and the repository, a
setting). User, which never branches on the provider: proposals-github (its pull requests: read,
opened, merged, closed, and the credential of its `remote()`). The steward's workspace never reads
`repo.github`: execution-do pushes to `proposals.remote()`. Without a provider nothing is connected. Suite: `createGitHubConformance` (repo-github-app in
Bun and in workerd, repo-github-token).

### `proposals` ([proposals.ts](../packages/contracts/src/proposals.ts))

The agent's changes to itself, waiting for an operator (SPEC §6). The steward proposes the same way
whatever the provider: it clones `remote()`, commits on `pikit/self/<topic>` and pushes it; the
pushed branch is the proposal (its head commit's first line the title, the rest the description).

```ts
interface Proposals {
  status(ctx): Promise<ProposalsStatus>;   // ready or not, part by part; the deploys when known
  list(ctx): Promise<ProposalList>;        // where they live, checks before or after approval, open then closed
  get(id, ctx): Promise<ProposalDetail>;   // description, files with patches, checks, deploy
  approve(id, { head, override?, operator }, ctx): Promise<ApproveOutcome>;
  reject(id, { comment?, operator }, ctx): Promise<RejectOutcome>;
  remote(ctx): Promise<ProposalsRemote | undefined>; // a path with serve(), or an https URL with authorization(), for trusted code
}
```

- An id is the branch's topic. Only branches under the prefix of the project's own repository are
  proposals: anything else is `not_found`.
- An approval requires the exact `ProposalDetail.head` the operator reviewed. Omitted, empty or
  stale heads are `moved`, including with `override`; the HTTP route rejects an absent or malformed
  head as `400 invalid_request` before invoking the provider. Override only bypasses failing checks.
- An action is refused as an outcome, before anything is written: `not_found`, `not_open`, `moved`
  (the head is not the one the operator read), `checks_failing` (unless `override`), `wrong_base`,
  `not_mergeable`. A failure to reach where proposals live is `ProposalsError` with a code
  (`not_connected` while not set up, `rate_limited` with `retryAfter`…); the HTTP status is the
  route's (admin-proposals maps each code to one).
- What only some providers have is optional and in plain words: `ref` (`#42`, how the place proposals
  live names one), `draft`, `mergeDetail` (why it does or does not merge), `previewUrl`.
- An https remote's `authorization()` is read when git needs it, and rejects, saying why, when the
  credential cannot be had now; trusted code sends it to that remote alone.
- A `path` remote is a repository on this machine: plain git reaches it as `file://<path>` (the
  steward's steps say so), with no fence for a shell on the same machine. Its `serve(request)` is the
  same repository over git's smart HTTP, for a shell that cannot reach the path: only the three smart
  endpoints under any URL (`404` otherwise), clone and fetch of every branch, and a push only when each
  of its commands creates or updates a branch under `branchPrefix`. The main branch, another ref or a
  deletion refuses the whole push before anything is written, as git's error (band 3 when the client
  asked for a side band, else `ERR`), so git prints why; `503` before the repository is ready; never
  throws. Only trusted code calls it (execution-gondolin answers its VMs' requests with it, in the
  host); nothing exposes it on a network. Suite: `createProposalsServeConformance`, whose requests
  are built without a git client (pkt-lines, an empty pack): the advertisements, a push that creates
  and updates proposals, and refusals (main, outside the prefix, a tag, another ref, the bare prefix,
  a deletion, an allowed branch beside main, an unreadable push) that leave every ref as it was.
- Providers, interchangeable: proposals-local (server: branches of a bare repository in the state
  volume, approvals for deployment-docker's deployer, which merges, checks, deploys and rolls back)
  and proposals-github (Cloudflare: pull requests opened for pushed branches, merged through GitHub's
  API, GitHub through `repo.github`). Users: admin-proposals (the dashboard's routes, view and section),
  extension-pikit-self (`remote()`, for the steward's steps), execution-do (`remote()`: the only
  remote its `git` pushes to, under its `branchPrefix`), execution-gondolin (a `path` remote's
  `serve`, answering its guests' git at a host only they have). Suite: `createProposalsConformance`
  (both providers); `createProposalsServeConformance` (proposals-local, where git is installed).

### External deployer protocol ([deployer.ts](../packages/contracts/src/deployer.ts))

`@pikit/contracts/deployer` is a separate subpath, not a capability: the external Docker deployer
cannot query an App's graph. `proposals-local` writes `{ decisions: Decision[] }` to `decisions.json`;
`deployment-docker` reads approved heads and writes `DeployerState` to `deployer.json`. Outcomes and
checks are indexed by the approved commit, not by whatever the branch holds later. Rejections carry
their optional comment and are never deployed. Both readers treat unreadable/unparseable files as
empty; these types do not add runtime validation or an isolation boundary.

The privileged deployer imports types only and still runs without project packages. Manifest
`compose` contributions activate it; command code never checks the proposals provider's id.
proposals-local declares `requires.deployment: ["proposals.deployer"]`, and its `compose` file implies
`services.compose`; the CLI refuses it unless the project's one deployment supports both, before
running hooks or Docker (SPEC §3.2). This is a CLI composition check, not an App capability or proof
that a deployer implements the protocol. The deployer's guard rejects changes to declared Compose
paths or their ordered list, including the merged result,
before checks/build/restart. It does not recursively fence files referenced by arbitrary custom
Compose `include`, `extends` or `env_file`; shipped overrides use none of these.

`createDeployerProtocolConformance` pairs the real proposal producer and deployer with real git and
a fake Docker runner: exact decision fields, rejection comments, approved versus moved heads, and
outcomes/checks read back by the proposal provider. Compose configuration is checked separately;
this is not a real image-build or production rollback test.

### `health` ([health.ts](../packages/contracts/src/health.ts))

`reporter(component)` returns `{ up(), degraded(reason), down(reason) }`; `snapshot()` returns
`{ status, components }`. A component's state is its last report; one that never reported is not
listed. Overall: all up is `up`; any degraded or a non-essential down is `degraded`; an essential one
down past the grace period is `down`. Reporting never throws or waits. Components report through
`useOptional("health")`. Provider: health-registry (also `GET /admin/api/health-registry` and a
dashboard view). Users: channel-telegram (each bot), server-bun (`/health` answers its status),
extension-tracing (degraded when the collector did not take a batch of spans). Suite:
`createHealthConformance`.

### `email.send` ([email.ts](../packages/contracts/src/email.ts))

One email to one person, for a component that must reach someone by email (a verification, a
password reset, a sign-in link, an invitation).

```ts
interface EmailSender {
  send({ to, subject, text, html? }, ctx): Promise<{ id: string }>;   // the provider's id, once it accepted it
}
```

- One recipient per call, a plain address; `subject` and `text` not empty, the subject on one line.
  Anything else is `invalid` before a request is made (`emailMessageProblem`, which every provider
  runs first).
- The sender is the provider's (its `EMAIL_FROM` variable): a component never picks one.
- Every rejection is an `EmailError` with a `code`: `invalid` (the address or the message: never
  retry), `rejected` (the provider refused: an unverified sender, a suppressed address, a suspended
  account, its credentials) or `unavailable` (the network, a timeout, a cancelled `ctx`, 429, 5xx:
  retry later; one after the request left may have been sent). The provider retries nothing and
  stores nothing.
- No error message or log line holds the subject, the text, the html or a link (a link is a sign-in):
  what the provider's API says is cleaned by `emailErrorDetail` first.
- `ctx` bounds it (a cancelled one sends nothing, or stops waiting), and so does the provider's own
  timeout.

Providers, variables only (a `fetch` to an HTTP API, both targets): email-resend (Resend's
`POST /emails`, `RESEND_API_KEY`) and email-ses (Amazon SES v2 `SendEmail`, signed with SigV4 over Web
Crypto, `AWS_SES_*`). Optional for channel-web's accounts and artifacts-sql's guest invitations
(default App only, not their Worker halves). Suite:
`createEmailSenderConformance`, against a fake of each provider's HTTP API (both providers).

## Projects: who changed what, and a space's record

The contracts of [projects](../features/projects.md): a project is the record of one space, shared by
its members and agents, with no approvals and every change logged. They are in `@pikit/contracts`
(not a registry's own) because several kit components use each of them (channel-web, projects-context,
memory-recall, tool-space-files, projects-sql). projects-sql provides `projects`; tool-space-files
`space.files`; convert-workers-ai `document.convert`; `principals` has none in the kit.

### `Author` and `Change` ([change.ts](../packages/contracts/src/change.ts))

Shared vocabulary of the append-only change logs three stores keep (projects-sql, memory-sql,
tool-space-files) and one page merges (channel-web's History).

```ts
type Principal = { channel: string; id: string; name?: string };   // a Sender's shape; name shown, never checked
type Author =
  | { kind: "person"; principal: Principal; conversation?: string }  // conversation: the chat a command was typed in
  | { kind: "agent"; agent: string; conversation: string; for?: Principal } // for: the person the run answered
  | { kind: "operator"; id: string }
  | { kind: "component"; name: string };
type Change = { n; at; by: Author; action: "added" | "changed" | "removed" | "restored";
  item: { kind; id; title }; version?; restores?; restorable: boolean; redacted?: { at; by } };
```

- The author is set by the component that took the change, from what it authenticated, never from a
  model's or a page's words; every actor checks it on arrival with `parseAuthor` (`parsePrincipal`,
  `ChangeInputError`, never echoing the value).
- Every change is logged with its author in the same transaction as the change; a repeat that changes
  nothing logs nothing. `n` is gapless per log, never reused nor rewritten: no method edits or deletes
  an entry; `restore(n)` appends a `restored` entry and brings back exactly the state before `n` (its
  original author kept on the item). Exceptions, not members': an operator's `redact(n)` (who and when
  stay, `redacted` shows it, `restorable: false`), retention (`CHANGE_RETENTION_DAYS`, 365) and an
  owner's purge. Past retention or redacted, a restore is `gone`.
- Helpers: `changeTitle` (one line, 120 characters), `principalKey`, `samePrincipal`, `pastRetention`,
  `parseChangePageRequest` (`{ before?, limit }`, newest first, at most `CHANGE_PAGE_MAX`).

Suite: `changeLogCases(group, open, authors?)` (`@pikit/contracts/testing`), run inside each store's
suite with a subject that adds, changes, removes and restores one kind of its items: one entry per
change with its author, versions growing, restore exact (an addition, a change, a removal, a restore of
a restore), the earlier entries byte for byte after every operation, and with the optional fixture
methods a repeat that logs nothing, retention (`gone`), redaction, and a write failing before its
commit leaving neither item nor entry. `change-log.test.ts` checks the cases catch five broken stores.

### `artifacts` ([artifacts.ts](../packages/contracts/src/artifacts.ts))

Experimental, provided by `artifacts-sql`. A trusted channel supplies `who` and the comment author's
name, never a page or model. `run` checks ownership, named grants or current project membership.

- `access` replaces the audience: `readers` with optional `readerRoles` keyed by granted principal,
  and/or `project` with `projectRole`. A role alone grants nothing; a caller holding both grants gets
  the higher role, and a named grant survives leaving the project. Non-owners see their `role`, not the
  audience or publication. A viewer (default) sees the current revision and its comments; a commenter
  can also post and reply; an editor can also read structured `source` and append revisions.
- `dashboard:<operator>` principals come only from trusted dashboard ingress. They may do what an owner
  does on any artifact except `remove`; they cannot `list` and use `inventory` (all objects, filtered,
  no bearer tokens or keys). Their revisions record them as author; ownership never changes. Their
  single reads (`get`, a save's result) say `operator: true` and `ownedBy`, the owner's principal.
- `create` and `update` take a title, kind `document` and a format 2 source (an allowlisted Plate
  value; format 1 sources are returned migrated). Designs are no longer created.
  `create` may carry a trusted `project` (set by tools from the conversation, never by a model or a
  page): the caller must be a current member, and the artifact is created shared with it as editor in
  the same commit. Revisions never change access.
  `update` keeps the kind and requires `expected` to match the head or returns `conflict`. A save by
  the head's author within 10 minutes of that revision's first save replaces it in place (`coalesced`,
  same version) unless it is version 1, a restore, publicly pinned, invited or commented on. The
  source stays separate from the render. Workspace bundles and blob keys are provider concerns.
- `comments` returns messages and `canComment`. Replies inherit the thread's revision and optional
  anchor (`gallery`, `document` or `page`; stored `design` anchors are only read). Authors may delete
  their own visible messages; a thread's author (still a commenter), the owner and operators resolve or
  reopen it; the owner and operators delete any message and see earlier revisions' comments.
  `comment` takes up to 10 `mentions` (web principals with channel-supplied names): only those with
  access now (owner, named readers, current project members) are kept, never the author, and returned
  as `mentioned` for notification. `people` lists who may be mentioned. A new thread anchored on a
  document block may carry a `suggestion` (Markdown, 16 KiB) for that block; `applySuggestion`
  (owner, editor, operator, with `expected`) replaces the block in one update and resolves the thread.
- A gallery's `get` carries `items` from the bundle's validated `artifact.json`, as plain data. Deleting one message preserves the others.
  Any reader's `get` and `list` carry `assistant`, the agent whose tool created it.
- `requestAccess` (a signed-in web person, optional `message` up to 500 characters) answers
  `{ok: true, requested: true}` for an unknown id, a readable one, a duplicate or a rate-limited request
  alike; only a real request is stored (one pending per artifact and principal, 20 per principal per
  hour) and only then returns `notify: {owner, title}`, for the channel to tell the owner, never the
  requester. Owner or operator: `requests` lists the pending ones (`[{id, principal, message?,
  createdAt}]`), `decideRequest` approves (adds or updates the requester's named grant with `role`,
  default viewer; other grants and the project unchanged) or denies, answering `decided`; `conflict`
  once decided or with 64 named readers. Their `get` adds `pendingRequests` when there are any; an
  `access` that names a requester settles their request.
- `list` filters before paging: `q` (literal, ASCII case-insensitive title substring), `kind`,
  `owner` (`me` or `shared`) and `sort` (`updated`, `created`, `title`). Its items add a document's
  `excerpt` and a gallery's `artifact.json` item `count`; list and detail flag `thumbnail` when the head
  has `thumbnail.png|jpg|webp` (at most 512 KiB) at its root.
- Optional `download` (ZIP of a revision's files, or a document as `md` for source readers or its
  `html` render) and `thumbnail` return a stream for the channel to serve on its own session, never a
  bearer URL. Readers get the head; only owners and operators an older `version`.
- Owner, operator, editor or commenter: `history` (newest first, `before` exclusive, `restoredFrom` on
  restores) and `revision` with a private preview; viewers neither. Only owners and operators see
  `author` and, for documents, the revision's `source`. Owner or
  operator: `restore` of an older version as `expected + 1` without changing grants or publication. Only the
  owner or an operator changes access, publishes or unpublishes; only the owner removes the artifact.
- `domains` lists isolated content hosts. `preview` issues a temporary bearer URL for one revision;
  each file request rechecks access. Optional `guests` lets the owner list, invite and revoke. A
  recipient redeems an emailed single-use code for a read-only preview, not an account or session.
  Guest and public links are independent of account grants and never follow edits or restores.

See [Artifacts](../features/artifacts.md) for the tools, limits and deployment checks.

### `projects` ([projects.ts](../packages/contracts/src/projects.ts))

```ts
interface ProjectStore {
  create(input, caller, ctx); list(query, caller, ctx); locate(id, ctx);          // the directory
  get(space, caller, ctx); roleOf(space, principals, ctx); update(space, change, caller, ctx);
  members(space, page, caller, ctx); addMember(...); removeMember(...); transferOwnership(...); syncMembers(...);
  instructions(space, { version? }, caller, ctx); setInstructions(space, { text, ifVersion }, caller, ctx);
  documents(...); putDocument(space, { id?, title, text, mode: "core" | "reference", source?, ifVersion? }, caller, ctx);
  removeDocument(...); read(space, id, { part, version? }, caller, ctx); versions(...);
  search(space, query, limit, caller, ctx): Promise<ProjectSearchHit[]>;
  links(...); addLink(...); removeLink(...);
  context(space, known, caller, ctx): Promise<ProjectContext | "unchanged" | undefined>;
  changes(space, page, caller, ctx); restore(space, n, caller, ctx); redact(space, n, caller, ctx);
  remove(space, caller, ctx); recover(space, caller, ctx);
}
```

- A project is the record of one space (`Project.space`, fixed for good; `project:<id>` for a new one,
  an existing space adopted by a trusted caller; one project a space, `space_taken`).
- `Caller` is `people` (every principal the channel authenticated for one person), `operator`,
  `component` or `agent` (its `spaceOf(CONVERSATION)`, conversation, and the person it answers). Every
  call is checked in the project's actor: a non-member and a missing project are both `not_found`; an
  owner's act by a member, an agent outside its space or writing what people write, people naming a
  space or an id, a sourced member removed by hand, are `forbidden`.
- Collaborative: any member changes the record's name and description, instructions, documents, links,
  adds people and restores; the owner alone archives, removes, transfers, removes others, sets
  `agents`, and restores the record's and members' changes (`OWNER_RESTORES`); exactly one owner,
  always. Agents read, search and add links. `redact` is operators', `syncMembers` components'.
- Membership: `manual` members never expire; a sourced member counts while `checkedAt` is within
  `staleAfterMs` (`memberIsCurrent`, `roleOfMembers`: `roleOf`'s one rule, owner wins). `members` lists
  the owner first, then the others in the order they were added; `versions` oldest first (as
  `space.files.versions`).
- Versions and `ifVersion` (`conflict`), bounds (`limit`: the core documents within the provider's
  `coreTokens`, which every `Project` says, `Project.coreTokens`, for a page's meter and an agent's
  section; the refusal says how many are left), credentials `refused` unechoed, `ProjectError` codes `not_found`, `forbidden`,
  `conflict`, `gone`, `space_taken`, `limit`, `refused`, `invalid`.
- The agents' one read path spans three stores, so its vocabulary is here: `ProjectSearchHit` (`ref`,
  `kind`: `instructions`, `document`, `link`, `rule`, `note`, `summary`, `file`; title, snippet, author,
  version, part, date), `ProjectItemRef` with `formatItemRef`/`parseItemRef` (what `project_read`
  takes), `mergeSearchHits` (one from each store in turn, each ref once) and `addedToProject(title)`, the
  line every tool that adds to a project ends its result with.

Provider: [projects-sql](../registry/components/projects-sql/README.md) (a directory actor and one
actor per project, over `storage.sql`; a Worker half and the admin routes `/admin/api/projects*`).
Users: channel-web, projects-context, memory-recall, tool-space-files. Suite: `createProjectsConformance`
(`@pikit/contracts/testing`), with the note's negative cases (a non-member writes nothing, a removed
member's writes stop, sourced members expire, an agent stays in its space, the owner's acts (and an
operator's on any project: hand-over, removal, archive, as channel-web does for a removed user), restore
exact, the log not rewritable by members, conflicts, the core budget, search in its project,
credentials, malformed callers, context `unchanged`, removal and recovery, restart) and
`changeLogCases` over documents (with a repeat, retention, a redaction and a write failing before its
commit, through the subject's `advance` and optional `failNextCommit`); projects-sql passes it on a
server and in the workerd lane. One provider: `experimental`.

### `space.files` ([space-files.ts](../packages/contracts/src/space-files.ts))

The files a space keeps, people's uploads and agents' saves alike: `list`, `file`, `get`, `download`
(a stream), `save(space, { name, description, bytes, type?, id? }, by, ctx)` (the one function the tools
and the upload route call: names, limits, a credential's shape in a text file refused, bytes first,
then the row and its log entry), `versions`, `trash` (30 days, `SPACE_FILES_TRASH_DAYS`; an agent only
what agents alone saved, `mayTrash`), `search` and `text` (a file's text when it has one: text types,
or converted with `document.convert`), `changes`, `restore`, `redact` (operators), `purge` (a removed
project's space). Trusted code only: the caller decides who may act on a space and sets the author.
`SpaceFilesError` codes `invalid`, `not_found`, `forbidden`, `limit`, `refused`, `gone`.

Provider: tool-space-files, on both targets: an index actor per space (`space-files:<space>`: rows,
text parts in FTS5, the log, the trash's sweep on `wakeups`), the bytes in `storage.blob` written by the
caller's App before the actor's one transaction; a Worker half (`worker`) gives it in the Worker's
App, with a `storage.blob` every App reaches (storage-blob-s3 is in both). Its suite runs
`changeLogCases` twice (people and a component; agents, who trash only what agents saved) and the
contract's negative cases. Users: channel-web, projects-context, projects-sql.

### `principals` ([principals.ts](../packages/contracts/src/principals.ts), optional)

The person behind a channel identity: `of(principal)` (the principal first, then the identities a
directory links to the same person by a verified email) and `find(email)` (only people the directory
knows; `[]` otherwise). Absent, a principal is only itself. No kit provider (rule 1): neural-agents'
people directory provides it. Users: channel-web, memory-recall.

### `document.convert` ([document-convert.ts](../packages/contracts/src/document-convert.ts), optional)

`accepts(type)`, `maxBytes`, `convert({ bytes, type, name? }, ctx): Promise<{ text } | undefined>`: a
document's text as Markdown (PDF, Office, OpenDocument, HTML, XML, CSV), at most `CONVERT_TEXT_MAX`,
never empty; `ConvertError` codes `invalid`, `too_large`, `empty`, `failed`, `unavailable`, never
quoting the document; nothing kept. Helpers for its users: `isTextType`, `mediaTypeOf`, `textOf`,
`cutText`. Absent, only text types are read. Provider: convert-workers-ai (Workers AI's
`toMarkdown`, `durable`; tested against a fake of the binding). Users: projects-sql's and channel-web's document routes, tool-space-files.

## A registry's own contracts

A registry adds a capability without changing the CLI: the defining component declares it in
`component.json` (`declares.capabilities`, and `declares.kinds` for a new prefix), keeps its type in a
file of its own (declaration merging on `AppCapabilities`), and ships a suite. Another component that
uses it carries an identical copy of that file. Redeclaring a kit capability is refused. This
repository type-checks as one program, so the kit's catalogue type leaves out what its registry
declares (`RegistryDeclared` in [capabilities.ts](../packages/cli/src/registry/capabilities.ts));
a project's own registry needs nothing of the kind.

### `approvals` (declared by approvals-sql, [contract.ts](../registry/components/approvals-sql/files/src/pikit/approvals-sql/contract.ts))

Exact actions waiting for a person's approval, recorded by trusted code ([features/approvals.md](../features/approvals.md)).

```ts
interface ApprovalStore {
  propose(request, ctx): Promise<Approval>;   // { idempotencyKey, action: { type, payload }, title, summary?, approvers, requestedBy, expiresAt? }
  list({ status?, cursor?, limit? }, ctx): Promise<{ items: Approval[]; next?: string }>;
  decide(id, { verdict, by: Sender }, ctx): Promise<DecideOutcome>;   // not_found | not_pending | expired | forbidden
  claim({ actionHash, conversationId, claimant }, ctx): Promise<Approval | undefined>;
  settle(claimant, { kind: "executed" | "failed", detail? }, ctx): Promise<Approval | undefined>;
}
```

- An approval is one immutable action, identified by `actionHash` (SHA-256 of its canonical JSON,
  `actionHash` in the contract file, Web Crypto). `propose` is idempotent by key; the same key with
  another action is `conflict`, a malformed request or no approvers `invalid`.
- Who decides is the proposer's policy (`approvers`: the whole sender `<channel>:<id>`, or
  `<channel>:*` for exactly that channel; an instance `telegram:ops` is its own channel, which
  `telegram:*` does not cover), held by the
  store: anyone else is `forbidden` and nothing is recorded. A decision is taken once; the same verdict
  again answers `ok` unchanged.
- Expiry is read with the owning App's clock: a pending or approved approval past `expiresAt` can be
  neither decided nor claimed.
- An approved action runs at most once: `claim` takes one approved, unexpired, unclaimed approval of
  that hash from that conversation; the same claimant again gets the same one, any other none.

Provider: approvals-sql (`storage.sql`, one actor `approvals-sql:approvals` through `actor.mailbox`;
both targets: on `durable` one Durable Object, the Worker's App reaching it through the Worker half). Users: extension-approvals (`request_approval`, a `beforeTool` claim, an `inbound.normalize`
stage that records answers; it asks for, and claims from, the conversation's origin, so a delegated
agent's approval is the chat's and any conversation of that tree may use it, none of another),
admin-approvals (`/admin/api/approvals`). Suite:
`createApprovalsConformance` (approvals-sql's `conformance.ts`).

### `memory` (declared by memory-sql, [contract.ts](../registry/components/memory-sql/files/src/pikit/memory-sql/contract.ts))

What the agents of a space remember, and what each person prefers
([features/memory.md](../features/memory.md), the worked example; [features/spaces.md](../features/spaces.md)).

```ts
type MemoryOwner = { type: "space"; space: string } | { type: "agent"; agent: string } | { type: "person"; channel: string; id: string };
type Memory = { id: string; kind: "fact" | "summary" | "rule" | "preference"; status: "active" | "pending"; text: string; createdAt: number; updatedAt?: number; by?: Author };
type NewMemory = Memory without updatedAt, with by: Author;   // what remember and replace take
interface MemoryStore {
  ownerOf(conversation): MemoryOwner;                         // its space's (spaceOf), or its agent's own (the provider's config)
  list(owner, { kinds, status? }, limit, ctx): Promise<Memory[]>;
  get(owner, id, ctx): Promise<Memory | undefined>;
  remember(owner, memory: NewMemory, ctx): Promise<void>;     // idempotent by id
  approve(owner, id, kind, by, ctx): Promise<boolean>;        // pending -> active
  forget(owner, id, { kinds, status? }, by, ctx): Promise<boolean>;
  replace(owner, id, memory: NewMemory, ctx): Promise<Memory | undefined>; // new words as one change
  search(owner, query, limit, ctx, filter?): Promise<MemoryMatch[]>;       // FTS5; default facts and summaries
  changes(owner, page, ctx): Promise<ChangePage>;             // its change log (rule, note, summary, preference)
  restore(owner, n, by, ctx): Promise<Change>;
  redact(owner, n, by, ctx): Promise<void>;                   // operators only
  purge(owner, ctx): Promise<void>;                           // a removed project's space
}
```

Authors, the change log, `replace`, `restore`, `redact` and `purge` ([features/projects.md](../features/projects.md)):
every write names its `Author` (checked on arrival with `parseAuthor`, kept on the memory as `by`, with
`updatedAt`); every change that changes something appends one entry to the owner's log in the same
transaction (a repeat none); `restore(n)` puts back exactly the state before `n` (the original author
included) as a `restored` entry of its own; `replace` is one change (one restore brings the old words
back); `redact` is an operator's only (`forbidden` otherwise), `gone` past 365 days or redacted;
`purge(owner)` for a removed project's space. `search`'s filter reaches rules too (default facts and
summaries).

Per owner: a space's memory is shared by every agent working there, an agent kept apart has its own
across its spaces, a person has their preferences. A space or an agent keeps facts, summaries and
rules; a person keeps preferences; a rule or preference is `active` or `pending` (an agent's proposal
waiting for a person), the caller's choice: memory-recall keeps nothing pending in a project's space.
`remember` idempotent by id (a proposal never demotes an active rule); a rule's or preference's id is
its words' (`memoryItemId` in `contract.ts`, used by every component that adds one: memory-recall's
tools and `/rules`, channel-web's Memory tab), so the same words are one rule wherever they are added; a text with a known
credential's shape (`credentialSettingProblem`), an empty one or one over 4000 characters refused,
keeping nothing and never echoed; search over facts and summaries never a syntax error, whatever the
query; committed before each call resolves. Provider: memory-sql (`storage.sql` of one actor per
owner, `memory:space:<space>`, `memory:agent:<agent>`, `memory:person:<channel>:<id>`, reached
through `actor.mailbox`; on Cloudflare the owner's Durable Object), whose config `agentScope` names
the agents kept apart; its Worker half (`memory-sql-worker`) gives `memory` in the Worker's App
through `actor.mailbox` only. Users: memory-recall (the `memory` extension: a stable section with the
active rules, the run's people's preferences, facts and summaries; `remember`, `forget`, `recall`,
`read_memory`, `propose_rule`, `propose_preference`; in a project's space, with optional `projects`,
`project_note` and `project_rule`, active at once, through `offerTools`, and no section; the commands
`/rules`, a project's members' in its space, and `/prefs`), memory-summaries (a structured summary of
each quiet conversation into its owner, from the answers feed, by `{ kind: "component" }`; both
targets), projects-context (`project_search`, `project_read`), channel-web (a project's Memory and History tabs)
and projects-sql (`purge` of a removed project's space),
each with an identical copy of `contract.ts` (memory-sql's `contract-copies.test.ts`). Suite:
`createMemoryConformance` (with `changeLogCases` over rules), on memory-sql over mailbox-local's double,
through its Worker half, and over storage-do and actors-do in the workerd lane (from an object's App
and from the Worker's). One provider: `experimental`.

### `scheduler` (declared by scheduler-sql, [contract.ts](../registry/components/scheduler-sql/files/src/pikit/scheduler-sql/contract.ts))

Prompts scheduled into a conversation, at a time or on a cron ([features/scheduler.md](../features/scheduler.md)).

Jobs `{ id, key, prompt, when: { at } | { cron, timezone }, missed: "skip" | "once" }` in a
conversation: `schedule` (idempotent by id), `get`, `list` (by key, by id prefix, paged), `cancel`, and
`handle`, the one tick handler. Ticks never early, at least once with their identity (`tick`, the
scheduled time), missed ones by the job's policy, an `at` job ended with its tick, jobs durable across
restarts. Provider: scheduler-sql, its only one (`experimental`). Users: scheduler-admit (the handler:
each tick admitted into its existing conversation, sender `scheduler`), tool-schedule (the key of
the conversation's origin: a delegated agent's prompt comes back to the chat, answered by its agent),
scheduler-routines, each with a copy of `contract.ts`. Suite: `createSchedulerConformance`
(scheduler-sql's `conformance.ts`). Both targets: a job is kept by the App that scheduled it (on
`durable` an actor's own: a conversation's object, the routines' actor), and scheduler-admit sends each
tick to its key's actor through `actor.mailbox`; nothing lists across actors.

The offer resolver uses this extended catalogue too. A declared single capability may set
`offer: true`: if the target and App have exactly one eligible provider, `add` and `new` offer it
and its required providers. Several providers remain an explicit choice; a Worker-only provider
never satisfies a default-App requirement. Keyed or unmarked capabilities are not auto-offered.

# Changelog

What changed for someone who uses pikit, newest first. Components version on their own; each
line names its area.

## Unreleased

### Skills for AI agents (`.agents/skills/`)

- One skill, `pikit`, instead of `pikit-component`, `pikit-extension` and `pikit-view`: a short
  `SKILL.md` (what pikit is, where the kit is, knowing the project, which reference a change needs)
  and `references/component.md`, `extension.md` and `view.md`, read when the change needs them.
  `pikit new` copies the folder; extension-pikit-self's guide points the steward at it. A project made
  before copies it by hand and removes the three old folders.

### Dashboard (`registry/dashboard/`)

- A conversation's header shows who it is with as an info button (the icon alone, square like the
  header's other buttons; who it is in its label and tooltip); its Details popover is unchanged.
- Home is no longer a view: what the App is made of (where it runs, its agents, its components by what
  they are for with each one's details and config, the wiring) is the Settings dialog's **App**
  section, the dashboard's own after General. `/home` is gone (`pikit upgrade` deletes its files); `/`
  still opens New chat. `views/home/overview.ts` is `lib/composition.ts`, and `@pikit/home` is
  `@pikit/app-settings`.
- Delivery lists problems, per answer: the answers stuck (retrying, or waiting over a minute), those
  not delivered (given up: why, when), and, folded, those possibly delivered twice; each opens its
  conversation. With none, "Every answer was delivered", with how many were as far as the queue's
  receipts go. The queue is read once for the whole dashboard (`lib/delivery.ts`, `delivery-feed.ts`).
- A view may put a dot on its sidebar icon (`defineView`'s `badge`, `SidebarDot`): Delivery's while an
  answer is stuck or was given up within a day.
- A conversation shows a quiet note where an answer of it was given up or is stuck (`Not delivered:
  <why>`), with a link to Delivery (on a server, where Delivery is read).
- In another channel's conversation, a muted line above a message says when it is not the
  conversation's person: "You, from the dashboard" (another operator's: their id) above an operator's
  follow-up, "Scheduled" above a scheduled one. Read from the request its transcript entry names, never
  from its text (`views/conversations/from.ts`; the shared `ConversationView` and `UserBubble` take a
  `from`).

### Components

- execution-gondolin (security): a secret's value goes only in the request headers named for it. A secret
  is `{ name, hosts, headers? }`; `headers` (lowercase header names, at least one) defaults to
  `["authorization"]` (Basic credentials in it included). Gondolin replaced a placeholder in every
  header, so a guest could send `User-Agent: $GITHUB_TOKEN` to `api.github.com` and read the value back
  wherever the API stores or echoes that header. Now the host answers a request with a secret's
  placeholder in any other header itself, `403` naming the secret and its headers (never a value),
  and sends nothing, whatever its host (`secret-headers.ts`, before Gondolin substitutes). Breaking
  for a secret an API reads from another header (`X-Api-Key`): name it,
  `headers: ["x-api-key"]`. Responses are still not rewritten: an API that echoes a credential it
  received gives it to the guest (README, "Network and secrets", says why: Gondolin would buffer
  every download).
- runtime-pi: an image that is not a whole file (a `read` that ran beside the `bash` still writing it) no longer
  blocks its conversation: Anthropic refused every later request with 400 "Could not process image". Each request
  leaves it out, a text in its place naming the file to read again; the transcript keeps it, so a conversation
  already blocked works again at its next message. Upgrade runtime-pi's tests and the vendored kit together: a
  test image that reaches a model request must be a whole file (`WHOLE_IMAGES` of `@pikit/pi-adapter/testing`).
- runtime-pi: long conversations stay bounded (README, "Long conversations"). Every agent's model request
  carries its newest images within `requestImages` (config; default 8 MiB of base64 down to 4 MiB, 100 images
  down to 80, each target below its trigger): past a trigger the oldest are left out, in steps so the prompt
  cache holds, each replaced in that request by a text naming the file to read again and whether the model saw
  it; the transcript keeps them. A designer's thread of 178 frames sent 27 MB a request and ran its Durable
  Object out of memory on every turn. And `compaction.maxContextTokens` (config, unset by default): a
  conversation compacts as if its model's window were at most that many tokens (a 1M-token model at ~950k
  otherwise), provider-failover chains included; after a compaction pi-durable loads only the entries from the
  summary on, so it bounds the object's memory too. Upgrade runtime-pi and the vendored kit together
  (`pikit upgrade`): the new config needs this `@pikit/pi-adapter`.
- execution-gondolin: read-only reference mounts ([features/agent-sandboxes.md](features/agent-sandboxes.md),
  "Read-only reference mounts"). `readOnlyMounts` (the base's or a profile's, a profile's map replacing
  the base's whole; default none) maps a guest path to a host directory (relative to the working
  directory, or absolute): `{ "/opt/team/skills": "reference/skills" }`. The VM mounts it read-only
  (Gondolin's `ReadonlyProvider`), and the file tools read, list and find there without a VM, refusing
  every change (`permission_denied`, also through a link from `/workspace`): skills and reference
  documents an agent must `read` no longer have to go in the image, where `read` could not reach them.
  Checked at start: a guest path never `/`, `/etc`, over `/workspace`, `/tmp/pikit` or another one, nor
  in `/data`, `/proc`, `/sys`, `/dev`, `/run`; a host directory that exists, apart from the working
  directory and `root`. Behind execution-serve they are the sandbox host's; nothing changes in
  execution-remote or execution-serve.
- channel-web: a scheduled prompt's run in a web chat (tool-schedule, a routine: `scheduler:` requests)
  is read after the run before it, and its answer once. Its messages took the previous run's positions
  in the transcript (read among them, above the answer that scheduled it), and answer delivery, which
  knew only `web:` and `dashboard:` requests, wrote its answer a second time.
- **One conversation directory** (features/completed/conversation-directory.md): every view lists the
  same conversations with one title and the same "delete". The contract `conversations.directory`
  (`@pikit/contracts`, experimental, with its suite) and the `conversation.audience` pipeline (who
  belongs to which space, fail closed); `ConversationPlace.owner` (conversations-kv,
  conversations-file) and `agent.dispatched`'s `sender`. **conversations-directory** (new, both
  targets, installed by the dashboard's defaults in both Apps) records each conversation from the
  runtime's events, on Cloudflare in its object's outbox flushed to `conversations-directory:index` off
  the message's path (no index call while a message is handled), and titles it once by a model
  (`titleModel`, else its agent's). projects-sql grants a project's members its space; channel-google-chat
  gives a thread's first message as its first title. **admin-api** lists from it as an operator: Rename,
  "Hide for me", "Archive for everyone", "Delete for everyone" (which resets the key) and Restore, a
  `state` filter (`archived=1` is gone), ids `<key>~<id>` on servers too; its index
  (`conversation-index.ts`, `admin-api:index`, `admin_api_*` tables), titler and `titleModel` are
  removed. **channel-web** lists a person's chats and a project's from it (Hide for me, read marks,
  Archive and Delete for everyone by its owner, a project's owner renames and archives); its
  `channel_web_conversations` index, `titles.ts`, `titleModel` and the `/name` hand-off are removed.
  Breaking, no migration: renames, archives, deletes and provisional titles of existing conversations are
  lost (the directory rebuilds itself from the runtime at start and titles anew); the old tables are left
  unread. `pikit upgrade` of an edited admin-api or channel-web conflicts (`store.ts`, `routes.ts`,
  `backend.ts`).
- Object starts off a message's path (features/object-composition.md, parked; these kept): runtime-pi's
  start awaits no `model.credentials` call (one list prefetched, the agents checked at the first
  admission) and asks no drive wakeup where pi-durable's tables were never made; provider-failover's
  shared cooldowns are read at the first model request; memory-recall lists rules and facts in one
  `memory.list`. deployment-cloudflare's `pikit: object started` line says `isolate` (`new`/`warm`) and
  `startMs`; `scripts/bench-object-start.ts` measures a cold object's start (docs/benchmarks/object-start.md).
- channel-web and admin-api: a personal space. A web chat made in no project is in its user's space,
  `web:<user>` (`personalSpace`), and a conversation an operator starts in the dashboard is in theirs,
  `dashboard:operator:<id>` (`operatorSpace`): memory and saved files kept there reach every later
  chat of that person, as a project's reach its chats. Before, each such chat was its own space, so a
  fact `remember`ed in one was gone in the next. Only conversations made from now on: a space is
  recorded with the key's first resolve, for good. memory-recall's `remember` tells the model the
  space is not everywhere.
- admin-api on Cloudflare: an operator's message reaches the conversation's object with its operator
  (`admin-api.message` and `admin-api.start` carry `operator`), so the run's sender is
  `{ channel: "dashboard", id }` there too, as on a server; it was dropped at the call.
- projects-sql: `POST /admin/api/projects` (`{ space?, name, description?, owner, agents? }`, behind
  `admin.auth`): an operator makes a project, adopting an existing space (a Google Chat space's key) or
  a new one; a space that has one is `409` `space_taken` with that project's `id`. The dashboard's
  Projects view has New project.
- projects-context (new): the agents' one view of a project (features/projects.md), the extension
  `project`: a stable `<project>` section (members, instructions, rules with their source, the run's
  people's preferences, core documents within the agent's budget, the rest listed, notes, summaries,
  files, links) and the tools `project_search` (one search over `projects`, the space's memory and its
  files), `project_read` (any item by its ref) and `project_link`, offered only in a project's space
  (`offerTools`). Over `projects`; `memory` and `space.files` optional.
- Projects ([features/projects.md](features/projects.md)): a project is the record of one space,
  shared by its members, collaborative, every change in History with its author and undone by any
  member. **projects-sql** (new, both targets) is the store (`projects`: a directory actor and one
  actor per project, members with one owner, instructions and documents with versions, links, a change
  log with exact restore; a Worker half, the admin routes `/admin/api/projects*` and a dashboard view).
  **channel-web** keeps its projects there (its own `channel_web_projects` carried over once, same ids
  and spaces, then dropped): a project's page with Overview, Context (instructions, core and reference
  documents), Files, Memory, Members, Chats (every member's) and History (the three logs merged, with
  Undo), and a chat's "Added to the project" notices. **memory-sql** keeps who kept each memory and a
  change log per owner (`replace`, `restore`, `redact`, `purge`, a Worker half); **memory-recall**
  gives a project's space `project_note` and `project_rule` (active at once) and members' `/rules`;
  **tool-space-files** provides `space.files` (people's uploads, versions, trash, text search, a log)
  and `project_file_save`/`project_file_get` in a project's space. An agent naming `project`,
  `memory` and `space-files` sees one family of tools per space (the adapter's `offerTools`):
  `project_*` in a project's, today's elsewhere. memory-recall, tool-space-files and projects-context
  take the same two windows, `freshMs` and `noProjectMs` (tool-space-files' fixed minute is now a
  setting; projects-context's `noneMs` is renamed): give the three the same values. projects-context's
  `coreTokens` defaults to the project's own budget, and names the person a run answered as the
  project's members name them.
- convert-workers-ai (new, Cloudflare): `document.convert` through Workers AI's `toMarkdown` (the
  Worker's `AI` binding: add `"ai": { "binding": "AI" }` to `wrangler.jsonc`): PDF, Office,
  OpenDocument, HTML, XML, CSV as Markdown; never images.
- router-rules: a rule matches lists, `conversations` and `actors` (a message matches when its chat
  is one of them, its sender one of them), instead of one `conversation` and one `actor`: one rule
  sends many chats to one agent. A list is never empty and names each id once (at most 1,000). The
  singular fields are gone and refused: rewrite `{ conversation: "42" }` as `{ conversations: ["42"] }`,
  and the rules an operator saved in the dashboard the same way. Its Routing section opens **By
  agent**: a card per agent ("Trader answers in → Google Chat · 63 chats"), its chats as chips with
  their names when the dashboard has seen them, added several at once, removed, moved to another
  agent, and the refusals' card; **In order** is the ordered cards, adapted to lists. A chat an
  earlier rule takes first is marked, and a search narrows both views.
- A snapshot's restore is bounded: workspace-local's and execution-gondolin's `snapshots` take
  `maxUnpackedBytes` (4 GiB: the tar after gunzip, headers included) and `maxEntries` (1,000,000),
  past which the whole restore is refused and nothing is left half-extracted (a gzip bomb never fills
  the disk); a checkpoint keeps to the same limits, so a host never saves what it would refuse.
  execution-remote refuses two hosts at one `url`, and warns at start of a key of `agents` no
  `agent.definition` has (a misspelled agent would work on the default host); the docs of sandboxed
  execution, agent sandboxes, targets and SPEC §6 say what is built.
- execution-remote reaches several sandbox hosts, an agent routed to its own
  ([features/agent-sandboxes.md](features/agent-sandboxes.md), "Several sandbox hosts"): config is
  `hosts: { <name>: { url, tokenSecret? } }`, `defaultHost` (required with several) and
  `agents: { <agent>: <host> }`, replacing `endpoint` and `tokenSecret` (no compatibility: move them
  into `hosts`). A conversation's sandbox is on its agent's host (a delegated child on its own agent's),
  `execution`'s own and any unnamed agent's on the default host; sandbox ids are unchanged. Each
  host's token is its own secret and goes only to that host; an unknown host, several hosts without a
  default, a bad name, an unset secret or two hosts with one token stop the App at start.
- execution-gondolin: a VM image per machine ([features/agent-sandboxes.md](features/agent-sandboxes.md),
  "Images per machine"). `image` (the base's or a profile's) is a Gondolin selector you built
  (`gondolin build --tag designer:1`), or `{ packages }`: Gondolin's default build with those Alpine
  packages, built on the host at the first start that needs it, kept under
  `<root>/.execution-gondolin-image/build-<digest>/` by Gondolin's version and the config, never
  rebuilt for a restart. `rootfsSize` (`"4G"`) grows each VM's root disk. An image that cannot be
  had refuses the start naming its machines; making a checkpoint or an image removes only those no
  machine uses. The README has a designer (Chromium, ffmpeg, ImageMagick: a banner rendered to PNG
  frames, an MP4 and a GIF) with its measurements: 42 s cold build, 0.7 s boot, 9.5 s render.
- Workspace snapshots ([features/workspace-snapshots.md](features/workspace-snapshots.md)):
  workspace-local and execution-gondolin take `snapshots: { idleMinutes: 10, maxBytes?, namespace? }`
  (with a `storage.blob`). A chat's workspace of an agent unused that long is saved to the bucket in
  the shared format (a gzip'd tar, then `manifest.json`) and deleted from the host, its VM closed
  first; the next resolve restores it, its SHA-256 checked, before anything runs. Never while a
  command, a file operation or a VM holds it; shared workspaces never. With `retentionDays`, the
  bucket's old snapshots are deleted instead of the local directories. Sandbox hosts become
  disposable (execution-gondolin's README has one with storage-blob-s3).
- storage-blob-fs and storage-blob-s3 stream (`putStream`, `getStream`, `maxStreamBytes`):
  storage-blob-s3 as an S3 multipart upload (`partBytes`, 16 MiB, one part in memory), aborted when
  the body fails, a part or the completion is refused, or the SHA-256 is another; storage-blob-fs
  through its temporary file. A `get` of a value larger than `maxBytes` is refused.
- execution-cloudflare-sandbox ([its README](registry/components/execution-cloudflare-sandbox/README.md)), new on
  `durable` (Cloudflare, a Worker of its own): a sandbox host on Cloudflare Containers speaking
  execution-serve's protocol (`protocol.ts`, a third identical copy), so execution-remote reaches it as
  one more host. One Durable Object and container per sandbox id and agent, the image, instance and
  internet per agent (wrangler's named `images`), every container call under its own deadline, the
  workspace saved to `storage.blob` in the shared snapshot format after 10 idle minutes and restored
  on the first operation of a new container (archives checked: nothing outside the root), streamed
  from the container to `putStream` and back (up to `maxStreamBytes`; the archive never whole in the
  object's memory). Never given secrets (a profile with `secrets` is refused). `registry validate`
  allows the shared `workspace-snapshots` namespace (`SHARED_NAMESPACES`).
- execution-boat ([features/sandboxed-execution.md](features/sandboxed-execution.md)), new on
  `server`: a sandbox host's `workspace` on boat.dev VMs, one per chat and agent, with a size and a
  saved-snapshot template per agent. Idle VMs are stopped after 10 minutes (never during a command
  or a process a command left), resumed on use, deleted after `retentionDays`; at most `maxVms` up.
  With `snapshots`, workspaces go to `storage.blob` in the shared snapshot format (namespace
  `workspace-snapshots`, `registry validate` allows it) and come back from it, streamed between boat's
  signed URLs and `putStream`/`getStream` (up to `maxStreamBytes`). No secrets in a VM
  (`noEnv`; `secrets` and `allowedHosts` refused: boat cannot restrict egress); the API key is the
  gateway's own `BOAT_API_KEY`.
- The workspace snapshot format has one implementation for every backend (`@pikit/contracts`'
  `workspace-snapshot.ts`): the archive's entries checked as they stream (`SnapshotTarCheck`,
  `checkSnapshotArchive`, the server restore's rules), and the steps of a backend whose archive is
  made in a container or a VM (`putSnapshotArchive`, `commitSnapshotManifest`, `readSnapshotArchive`);
  execution-cloudflare-sandbox and execution-boat dropped their own copies. A repository test
  (`tests/acceptance/workspace-snapshots.test.ts`) moves one workspace between the server helper,
  Cloudflare and boat, byte for byte.
- extension-tracing ([features/tracing.md](features/tracing.md)), new on both targets: agents
  naming `tracing` export their run, model-request and tool-call spans to Langfuse or an OTLP/HTTP
  JSON collector. Credentials come from named secrets; content is off by default, redacted and capped
  when enabled. Spans batch per run, retain trace identity across eviction, and collector failures
  never affect the run.
- tool-mcp-oauth (new, both targets): OAuth logins for MCP servers (Figma's remote MCP). tool-mcp's
  `auth: "oauth"` takes a server's tokens from the new keyed capability `mcp.auth`
  (`@pikit/pi-adapter/mcp`); one owner actor keeps each login and makes the only refreshes (one per
  server, for the token still current); `pikit tool-mcp-oauth login <server>` logs in on the
  operator's machine (dynamic registration with the server's `clientName`, PKCE) and uploads it, nothing
  kept locally. A server not logged in fails only its own tools and reports `health` degraded.
- tool-notify ([features/completed/tool-notify.md](features/completed/tool-notify.md)), new, both
  targets: `notify({ to, text })` sends a Markdown message to a chat the operator named (a channel
  instance and a key), send-only; `from` as tool-delegate's (the whole delegation chain), a rate limit
  per chat (`maxPerHour`), the sending agent's name first (`attribution: false` to drop it); stored in
  the destination's outbox by its actor (`tool-notify.enqueue`). tool-delegate's `chainOf`, `depthOf`
  and `callersOf` move to `callers.ts`, tool-notify's twin.
- Team commands and prompt templates ([features/slash-commands.md](features/slash-commands.md)):
  runtime-pi's `/stop`, `/status`, `/tasks` and `/cancel <id>` for anyone in the chat, each on the
  conversation it is typed in (a Google Chat thread), the tasks through the adapter's new
  `DurableRuntime.delegations` (the delegation tools' code path, scoped to the conversation); and
  agents-folders' `src/agents/<agent>/prompts/<name>.md` (Pi's format: `$1`, `$@`, `${1:-default}`,
  and the rest), each name a command in the generated file. A command may now answer `{ prompt }`, which
  `admitInbound` dispatches as the typed message (its id: a redelivery runs once) and admin-api as an
  operator's message. Run `pikit agents` again after adding templates.
- Files a user sends: channel-telegram and channel-telegram-webhook read a `document` and a `photo`
  (the caption is the text), channel-web's page attaches any file ("Add files"; the transcript keeps
  their names only); each file lands in the conversation's workspace, `attachments/<message id>/<name>`,
  and the agent is told its path. One protocol for every channel, channel-google-chat's moved into
  `@pikit/pi-adapter` (`collectAttachments`, `writeAttachments`): 10 MB a file, 25 MB a message (20 MB
  for the web chat on Cloudflare), a failed write never dispatched; server-bun's default body bound is
  64 MiB, for a chat message with its files ([features/rich-content.md](features/rich-content.md) "Built: files in").
- Spaces ([features/spaces.md](features/spaces.md)): channel-google-chat gives every thread its chat's
  key as its space; channel-web has projects (create, rename, delete when empty; a chat is made in one
  or none, for good), a chat of a project in that project's space.
- memory-sql, memory-recall, memory-summaries: memory per space, shared by its agents (`agentScope`
  keeps an agent's own), preferences per person; kinds `fact`, `summary`, `rule`, `preference`, rules
  and preferences pending until a person approves them (`/rules`, `/prefs`; `propose_rule`,
  `propose_preference`); FTS5 search with snippets, `read_memory`; structured summaries;
  memory-summaries also on `durable`. Old memories are not migrated.
- approvals-sql, extension-approvals, admin-approvals: also on `durable`. One Durable Object
  (`approvals-sql:approvals`) holds the approvals; approvals-sql and admin-approvals have Worker halves;
  an operator's decision is told through the asking conversation's actor (`admin-approvals.decided`),
  on a server too.
- scheduler-sql, scheduler-admit, scheduler-routines, tool-schedule: also on `durable`. A job lives with
  the actor that scheduled it (an agent's reminder in its conversation's object; the routines in one
  object, `scheduler-routines:routines`, synced by the Worker half at each start of the Worker's App: a
  refused routine fails the deploy); scheduler-admit sends each tick to its key's actor
  (`scheduler-admit.tick`, on a server too). scheduler-sql delivers 20 ticks per run, and a tick cut by
  its wakeup's cancellation is delivered again at once, not after the backoff.
- memory-summaries: a summary cut by its wakeup's cancellation (the slice deadline on Cloudflare, a
  stop) is written at the next run, not `idleMinutes` later.
- deployment-cloudflare: `createEntrypoint`'s options take the Apps' `clock` (tests).
- tool-space-files (new, both targets): files saved on purpose for a space (`files_save`,
  `files_list`, `files_get`, `files_delete`, versions), listed in a section, over `storage.blob`.
- storage-blob-fs (server) and storage-blob-s3 (both targets, any S3 API with SigV4): `storage.blob`.
- channel-google-chat, channel-telegram, channel-telegram-webhook, channel-web: commands typed in the
  chat run the App's `agent.command` (config `commands`: `"user"`, the default, the commands whose
  audience is `"user"`; `"all"`; or names), once per message, the note answered in the chat.
- execution-gondolin, workspace-local, execution-do: `retentionDays` deletes a conversation's
  workspace unused for that many days (off by default; shared workspaces never).

- Breaking: agent tools are named in lowercase snake_case, a family sharing its prefix. tool-ask-user's
  `askUser` is `ask_user`; tool-schedule's `listSchedules` and `cancelSchedule` are `schedule_list`
  and `schedule_cancel`. An agent that names the old ones names the new ones in its `tools`.
- tool-delegate: `delegate_tasks({ id })` shows how a task not waited for is going, running or
  ended: its agent's last 5 steps, oldest first (what it wrote, at most 300 characters; the tools it
  called, their arguments clipped to 120 characters, `running`, `ok` or `error`) and how long ago the
  last one was. Without an id, a running task's line ends with its latest step. Only the
  conversation's own tasks, as before.
- An agent's workspace is its own in each chat, and survives `/new` (on every target). The chat is the
  key of the conversation a person or a channel opened (`originOf(ref).key`): a reset (a new
  `conversationId` under the same key) finds what the agent wrote there, and a delegated child of the
  same agent works in its parent's workspace; a child of another agent in that agent's of the chat.
  execution-gondolin keys a sandbox by chat and agent, `<root>/chats/<SHA-256 of the chat's key>/<agent>/`
  (was `conversations/<conversationId>/<agent>/`), and takes `workspace: "agent"` (on the base or an
  agent's profile; default `"chat"`): one sandbox, `<root>/agents/<agent>/`, for every chat.
  execution-remote's server sandboxes are `k-<SHA-256 of the chat's key and agent>` (a delegated
  child's own key no longer counts); in a Durable Object nothing changes (the object already is the
  chat's). workspace-local's new default `per: "chat"` is `<root>/<agent>/_chats/<SHA-256 of the
  chat's key>/`; `per: "agent"` (the old default, `<root>/<agent>/`) and `per: "channel"` stay.
  Breaking: execution-gondolin's `conversations/` directories, server `k-` sandboxes of delegated
  children, and workspace-local's `<root>/<agent>/` files (unless `per: "agent"` is set) are left
  where they are, used by nothing; no migration.
- tool-delegate: who may delegate to an agent. An entry of `agents` takes `from`, the agents allowed
  to hand it tasks: a call is allowed only when the calling conversation's agent and every agent above
  it in the delegation are in it (no laundering through an allowed agent); refused, nothing starts and
  the model reads why; the description says `(only from: ...)`; a `from` name that is no
  `agent.definition` stops the App at start. Without `from`, any agent may, as before. The chain is
  in the child's key, now `delegate:<depth>:<chain>:<task id>` (was `delegate:<depth>:<task id>`),
  checked against the runtime's origin; an untrusted chain reaches no agent with `from`. Breaking:
  delegated conversations of the old format reach no restricted agent, with no migration.
- tool-delegate: a delegated agent missing something asks back instead of guessing, by convention:
  its task ends with an instruction to answer `QUESTION: ...`; a waited-for answer that is one is
  flagged in the call's result, and the description says to answer by delegating again with
  everything the task had plus the answer.
- admin-api: `/admin/api/delivery/pending` and `/receipts` give each piece the conversation it
  answers (`conversationId`, from its answer key).
- outbound-durable: with `health` installed, reports `degraded` while an answer is stuck for over a
  minute or one was given up within the hour, `up` otherwise; never blocks or throws.
- Self-improvement on a server is a lock with the agent's shell in a VM. proposals-local's
  `remote()` gives `serve`, the proposals repository over git's smart HTTP: clone, fetch, and pushes
  that only create or update `pikit/self/*` branches (main, other refs and deletions refused before
  git sees them, git printing why). execution-gondolin, with `proposals` installed, answers its
  guests' git at a host only they have with it, and adds `git` to the image; the repository and the
  decisions are never in the VM. Its doctor check notes when `execution-local` makes an approval a
  decision, not a lock.
- execution-gondolin: `packages`, Alpine packages added to the image once (a checkpoint every VM
  starts from); what the file tools change on the host, the sandbox's next command sees (Gondolin's
  mount caches are synced first: before, `git add -A` right after `write` could miss a new file or
  commit an edited one's old size).
- extension-pikit-self: a server's proposals are cloned as `file://<path>`.
- execution-gondolin: a machine per agent. `agents` maps an agent's name to a profile (`packages`,
  `allowedHosts`, `secrets`, `memory`, `cpus`), each field it sets replacing the base's; an agent it
  does not name, a misspelled one and `execution`'s own sandbox get the base. A sandbox is a
  conversation's and an agent's: its files are `<root>/conversations/<conversationId>/<agent>/`, and a
  delegated child of another agent works in a VM of its own. A VM gets only its machine's secrets;
  images of different packages coexist; `maxVms` counts every profile's VMs.
- execution-remote, execution-serve: every request of a conversation's sandbox carries
  `Pikit-Agent: <agent>` (a malformed one is `400 invalid_request`), so the host's profiles apply.
  Sandbox ids hash the agent in: `o-<SHA-256 of object id and agent>` in a Durable Object,
  `k-<SHA-256 of conversation key and agent>` on a server. Without the header, execution-serve gives
  each sandbox an agent of its own (`_<sandbox>`, never a profile's): workspace-local behind it is a
  directory per agent, or per sandbox without the header. Breaking: existing sandboxes (`o-<object
  id>`, `k-<hash>`, execution-gondolin's `conversations/<conversationId>/`) are orphaned, with no
  migration.
- workspace-local: an agent name may start with one `_` (execution-serve's agentless sandboxes,
  `_<sandbox>`), so a client's `execution` alone still resolves behind it.
- provider-failover: `accounts`, more accounts of an installed provider (`"anthropic-2": { provider:
  "anthropic" }`), each a model provider of its own (`anthropic-2/<model>`, for chains and agents)
  with its own credential in `model.credentials` (`pikit configure --login anthropic-2`) or its own
  variables (`env: { ANTHROPIC_API_KEY: "ANTHROPIC_API_KEY_3" }`), never the provider's. A chain moves
  from a rate-limited account to the next, and refused credentials cool only that account. A ChatGPT
  login and an OpenAI API key can now be in one chain (`openai` and an account of it).

### Contracts

- `AgentDefinition.thinkingLevel` (and `TurnConfig`'s, so `prepare` may change it): how much its model thinks
  before each answer, one of Pi's levels (`THINKING_LEVELS`, `isThinkingLevel`), checked by `defineAgent`.
  The adapter writes it to the conversation's `pi.agent`, so it goes with every model request of its runs
  (compaction's included); absent, `off` as before. runtime-pi's live overrides take it too: the
  dashboard's agent page has a **Thinking** select (General).
- `agent.observe`: a `TranscriptEntry` that placed a request's input names that request and its sender
  (`requestId`, `sender`), in pages and in `entries` events; no other entry does (the suite checks it).
  runtime-pi places every input as a `pikit.input` entry carrying its request id (requests, queued and
  steering ones, delegated tasks and their steers): no input of the runtime's is `pi.user` any more.
  admin-api's `ApiTranscriptEntry` carries both.
- Projects' vocabulary (features/projects.md): `Principal`, `Author` and `Change` (`change.ts`, with
  `changeLogCases`); the capabilities `projects` (`createProjectsConformance`), `space.files`,
  `principals` and `document.convert`. `Project.coreTokens` says the store's budget of core
  documents; `members` lists the owner first, then in the order added; `versions` oldest first. The
  suite holds an operator to the owner's acts on any project (what channel-web's removal of a user
  does). memory's `contract.ts` names a rule or preference by its words (`memoryItemId`,
  `memoryWords`), the one id every component that adds one uses. `createMemoryMailbox({ observe })`
  sees each call (a test counting what reached an actor). The adapter's `offerTools(extension,
  offered)`: an extension's tools chosen per conversation at each admission, and for a delegated child
  before its task reaches it (it was offered none of them: a delegated worker could not `remember`).
- `storage.blob` streams: `putStream(key, body, { contentType?, sha256? })` resolves with the size and
  SHA-256 stored and replaces the value only once all of it arrived and was checked (a body that
  fails, past `maxStreamBytes` or with another SHA-256, `BlobChecksumError`, stores nothing);
  `getStream(key)`; `BlobStorage.maxStreamBytes`. Every provider reads a body through
  `blobStreamChunks` (`createBlobHash`: SHA-256 in plain JavaScript). Five new suite cases, each
  checked against a broken double. The workspace snapshot format in `@pikit/contracts`
  (`snapshotId`, `snapshotArchiveKey`, `parseSnapshotManifest`, `deleteSnapshotsBefore`…) and the
  server's directory helper in `@pikit/contracts/snapshots` (server only: tar, checkpoint, restore,
  `WorkspaceSnapshots`).
- `ConversationRef.space` and `spaceOf(ref)`: the place several conversations share, given by the
  channel (`AdmitOptions.space`), recorded for good by `conversations.registry`, whose `resolve` now
  takes `(key, agent, { channel, space? }, ctx)`, and by the runtime.
- `storage.blob` (put, get, delete, list by prefix), with its suite `createBlobConformance`.
- `AgentCommand.audience` (`"operator"`, the default, or `"user"`; `listAgentCommands` gives it),
  `AgentCommand.run(conversation, args, ctx, sender?)` and `runAgentCommand(..., sender?)`;
  `commandOf` and `allowedCommands`; `admitInbound`'s `commands` runs a command typed in a chat after
  routing (outcome `command`, typed by `AdmitOutcome`).

- `ProposalsRemote`'s `path` variant has `serve(request)`, with its suite
  `createProposalsServeConformance`.
- `AgentDelegation` (`@pikit/pi-adapter/tools`) has `progress(api, id, context)`: a background task
  of the calling conversation (another's id is `not_found`) with its child's last steps
  (`DelegationProgress`, `DelegationStep`; `PROGRESS_STEPS`, `STEP_TEXT_LIMIT`,
  `STEP_ARGUMENTS_LIMIT`) and `updatedAt`, read from the child's entries in the parent's storage.
  The scripted test model (`@pikit/pi-adapter/testing`) also calls the tool a tool result names
  (`call: <tool> <json>`).

### Pi adapter (`@pikit/pi-adapter`)

- Pi 1.10.0, from 1.6.0 (`chord`, `pi-ai`, `pi-durable`, `pi-mcp`, exact pins). **Back up before
  deploying**: the first open migrates SQLite to schema v3 (plain text for indexed strings). Pi 1.6
  cannot reopen it. The Harness now writes `pi.tool` v5 and `pi.live` v4.
- Execution environments must implement `flushDir` alongside `flushFile`. Upgrade execution-remote
  together with execution-serve or execution-cloudflare-sandbox and its container image. Custom Pi
  extensions must use tagged tool parks, wraps, `onYield` and `beforeCompact` results.
- New provider subpath `google-ai-ultra` and lazy APIs `google-interactions`, `openrouter-chat-images`,
  `pi-decision` and `pi-image`.

- Each model request's images are bounded (`images.ts`): the runtime installs `pikit.request-images` and every
  conversation selects it after its agent's extensions, so its `beforeRequest` hook runs last;
  `DurableRuntimeOptions.requestImages` (default `DEFAULT_IMAGE_BUDGET`), `boundImages`, `omittedImageText`.
  `maxContextTokens` (`compaction.ts`, `compactionWithin`): models of a larger window get pi-durable
  `compaction.modelOverrides` that compact them as if their window were that, read live from the models. A
  conversation's `pi.agent` now lists `pikit.request-images` last (rewritten once, at its next admission). The
  scripted test model takes a `contextWindow` and answers a compaction's request short (`isSummaryRequest`).
- Broken images left out of every model request (`images.ts`, `dropBrokenImages`, `isBrokenImage`,
  `brokenImageText`), before the cut: one that is not a whole PNG, JPEG, GIF or WebP is a text in its place.
  `@pikit/pi-adapter/testing` exports `WHOLE_IMAGES`.

- On Pi 1.6.0 (`chord`, `pi-ai`, `pi-durable` and `pi-mcp` 1.6.0, exact pins), from 1.5.0. A
  conversation database a 1.6.0 Harness wrote is not meant to be opened by an older one
  (`pi.tool` version 4, `pi.generation` version 3): an App that ran on it does not go back to 1.5.0.
- pi-ai's fixes reach every provider: socket errors (`ECONNRESET`, `EPIPE`, `ETIMEDOUT`) and
  "Connection closed." are retried; Anthropic message threads are on for any provider on
  api.anthropic.com; `openai-completions` sends the `developer` role only to api.openai.com. New
  models (GPT-6.2 Astra and Sol, Claude Fable 5.2…) and the provider subpath
  `@pikit/pi-adapter/providers/qwen-token-plan-individual-cn`.
- `agent.observe`: a tool call pi-durable parks (`sleeping`, `waiting`) shows as `running`; a sleep that
  waits only for signals gives the runtime no time to wake for.

### CLI (`pikit`)

- `pikit registry validate` refuses an `agent.tool` a component's setup provides with its default
  config whose name is not lowercase snake_case (`^[a-z][a-z0-9]*(_[a-z0-9]+)*$`), naming the
  component and the tool. Names a config gives (tool-mcp's `<server>_<tool>`) are exempt.
- `pikit dev` stops a deployment's own `dev` on SIGTERM as on Ctrl-C: it aborts the `signal` the
  deployment's `dev({ cwd, signal })` now gets, so `celld dev` or `wrangler dev` stops and
  deployment-celld deletes `.dev.vars` and its derived config. Before, the CLI exited alone, leaving
  the command running and the secrets file on disk.

## 0.0.1 (2026-10-19)

The first release: a git tag and a GitHub release, not npm (each project carries the kit in its
`vendor/`). This is what it holds, by area, not the history of how it got there. No 0.0.x release
promises compatibility with the one before: no aliases, migrations or readers of older formats.

### Kernel (`@pikit/core`)
- `defineComponent` / `defineApp`: synchronous `setup` that only registers (`provide`,
  `provideKeyed`, `use`, `useOptional`, `useKeyed`, `on`, `pipeline`); the dependency graph is derived
  from it and validated in `create()`; `start`/`stop` in dependency order with deadlines and rollback
  (K2, K6). Typed events, ordered pipelines with priorities and halts, keyed capabilities with
  selection, per-component TypeBox config merged, validated and frozen (K4, K11).
- `Context` is pikit's own, Chord's shape (K5). `Target` is the runtime model, `server` or `durable`
  (K1). `describe()` and `APP_DESCRIPTION`, a frozen, versioned description on every context the App
  creates (K13). Exports held by `exports.test.ts`; `@pikit/core/testing` has the lifecycle suite and a
  manual clock.

### Contracts (`@pikit/contracts`, each with its suite in `@pikit/contracts/testing`)
- Agents: `defineAgent` (with `extensions` by name, and `steward: true` for the project's one steward,
  SPEC §6), `agent.runtime` (dispatch, abort, resume, and
  steer with `whenBusy: "steer"`; `agent.*` events), `agent.conversations`, `agent.submissions`
  (read-only: `pending`, `get` and the `answers` feed), `agent.state`,
  `agent.observe` (conversations with agent, busy state and cost; a transcript; a live event stream;
  usage), `agent.tool`, `agent.skill` (the project's skills, its catalog: an agent names the ones it
  knows in `skills`, as it names tools; live agents and overrides too), `agent.definition`.
  `ConversationRef.origin` (`originOf`): the conversation a delegated one works for, however deep,
  written by the runtime when it creates the child; `AgentRequest.parts`: a message's parts, brought to
  the answer of the run that takes it, once.
- Inbound and outbound: `admitInbound` (`inbound.normalize`, `route.resolve`; it refuses a message
  whose id starts with `dashboard:`, the operator's, which channel-http answers `400`) and its outbound
  counterpart `startAnswerDelivery` (a channel's answers from the `answers` feed and its own cursor,
  one ordered lane per conversation, retries with the channel's own waits, idempotency keys, a crash
  resends at most the piece in flight, marked; on `wakeups` in slices or a timer in the process; its
  header says once what direct and queued delivery each guarantee),
  `conversations.registry` (a key's runtime conversation, resolve and reset, and the channel the
  conversation belongs to for good: `ConversationRef.channel`, which every run sees), `outbound.queue` with
  `ChannelTransport` and `DeliveryError`, `Feed` (what must not be missed, read with a cursor, K3).
- Rich content: `InboundMessage.images` (a message's photos, dispatched as `AgentRequest.images`; an
  `inbound.normalize` stage may drop them); parts (`AppMessageParts` by declaration merging,
  `MessagePart` with its `fallback`, `OutboundMessage.parts`, `ChannelTransport.draws`), folded in one
  place, `messagePieces`, by both delivery paths and outbound-durable: a part a transport does not draw
  is its fallback text, a drawn one goes with the last piece, and an answer of parts and no text is
  still delivered (`AgentResult.parts`, `RunSettlement.parts`); the `question` part (`question.ts`:
  `questionProblem`, `questionPart`, `answerProblem`, `answerText`), vocabulary between the tool that
  asks and the channels that draw it; `AdmitOptions.beforeDispatch` may return a promise, awaited
  before dispatch; the `agent.partial` event (the answer as it is written, a notice for previews).
- Platform: `http.route` (fetch handlers by `"METHOD /path"`, parameters and prefix keys such as
  `GET /admin/*`), `admin.auth` (whether a request is an operator's), `secrets`, `storage.sql`,
  `storage.kv`, `actor.mailbox` / `actor.inbox` (C2: `send`, `call` answered by `answer`, and `stream`
  answered by `answerStream`, each value a JSON copy read as the caller reads, closed with its caller,
  failing with a coded `ActorCallError`; the inbox's `scope` says whether the App is every key's actor or one
  key's, what a component reads instead of the target), `wakeups` (C3), and `WORKERS_HOST` in
  `@pikit/contracts/cloudflare` (C5).
- `health` (`reporter(name)`: `up`, `degraded`, `down`; `snapshot()`), with its suite
  `createHealthConformance`: a component reports through `useOptional("health")`, so without a
  provider nothing changes. `outbound.queue`'s `pending(page)`: the pieces not settled yet (`queued`,
  `sending`, `retrying`), with their attempts, next try, last error (short) and whether they may repeat,
  never their text; its suite checks the states, settling into `receipts`, restarts and paging.
  `agent.observe` lists conversations in the runtime's order (creation order for runtime-pi).
- The channel suite checks any channel end to end, durability included (an answer settled while the
  channel was stopped, a lost event, retries in order, a cut send resent at most once, independent
  lanes, a transient admission failure never dropped, a redelivered reset command run once); the
  convergence suite checks crash recovery, of the outbox and of direct delivery over storage-kv-sql.
  The `agent.submissions` suite runs on runtime-pi, on SQLite and in a Durable Object.
  Contracts still without a suite are listed in `features/building-components.md`.
- `repo.github`: the project's own repository on GitHub, as connected (`repository`, `owner/name` or
  none), and a short-lived token for it (`token`, at least five minutes left;
  `GitHubNotConnectedError` while none is), never logged; suite `createGitHubConformance`.
- `proposals`: the agent's changes to itself waiting for an operator (`status`, `list`, `get`,
  `approve`, `reject` with typed refusals, `remote()`: where the steward clones from and pushes
  `pikit/self/<topic>` to); an id is the branch's topic, and providers are interchangeable; suite
  `createProposalsConformance` (the id as the provider lists it, no id reaching a branch outside the
  prefix, `checks_failing` held unless `override` where checks run before an approval, through the
  fixture's `failChecks`).
- `email.send`: one email to one person (`EmailSender.send({ to, subject, text, html? }, ctx)` gives
  `{ id }`), from the provider's `EMAIL_FROM` (a component never picks a sender); `EmailError`'s
  `invalid`, `rejected` and `unavailable`, checked first by every provider (`emailMessageProblem`);
  never a subject, body or link in an error or a log. Suite `createEmailSenderConformance`, against a
  fake of each provider's HTTP API.
- `http.route`: a handler reads the client's address the server saw in `x-pikit-client-address`
  (`CLIENT_ADDRESS_HEADER`): server-bun's socket peer, the Worker's `cf-connecting-ip`; a client's own
  copy never reaches a handler (a conformance case on the in-memory server, server-bun and the Worker's).
- `InboundMessage.images`: a message's images, dispatched by `admitInbound` as the request's images;
  `inbound.normalize` stages keep them unless they mean to change them.
- `agent.observe` is read-only for a reader its consumer authorized for that conversation: an operator
  (`admin.auth`), or a channel's user for their own conversation, to whom the consumer shows only a
  projection of what that user may see (channel-web's live view).

### Pi adapter (`@pikit/pi-adapter`, the only package that imports Pi)
- On `@earendil-works/pi-durable` 1.2.0 (with `chord`, `pi-ai` and `pi-mcp` 1.2.0, exact pins):
  `createDurableRuntime` runs `agent.runtime`, `agent.conversations` and `agent.submissions` on one
  pi-durable `Harness` per storage, over `storage.sql` (`openDurableStorage`; pi-durable's storage
  conformance passes on SQLite and on a Durable Object). Messages queued while a run goes are answered
  together by the next run, steers join the run going; settlements are grouped exactly by their
  inputs' commit and logged once in `runtime_pi_answers`. Each conversation sends the provider its own
  session id, the same on every turn, so prompt caches keyed on it hit. Messages left queued behind a
  failed run get a run of their own. A storage error, which closes pi-durable's Harness, fails only
  the call that hit it: the next call opens another Harness, and `onFailure` tells the host so it
  need not wait for one. On Cloudflare Workers an idle
  conversation's context and unobserved documents are not kept in memory (`contextRetentionMs: 0`,
  `documentRetentionMs: 0`), so no timer keeps a Durable Object alive after a run.
- `createDurableExecutionConformance` runs pi-durable's `ExecutionEnv` suite (readers, `watch`, argv
  `exec`, output streams) and then pikit's cases it lacks; `watch: false` and `shell: false` leave out
  what an environment does not have.
- `createWorkspaceGitConformance` (`@pikit/pi-adapter/execution/testing`): the steward's git steps
  through an environment's shell against a remote, with real git's meaning; given the remote's
  credential, that it appears nowhere the agent can read. execution-local (the machine's git) and
  execution-do (bun and workerd) pass it.
- A tool gives its run's answer parts with `withParts` (`@pikit/pi-adapter/tools`), collected in order
  into `AgentResult.parts`; runtime-pi re-emits pi-durable's partial answer as `agent.partial`, at most
  once per `partialEveryMs` (its config, default a second) per conversation, never after the run's end.
- Delegation (`AGENT_DELEGATION`, on pi-durable's subagents): `start` gives the task's id (the same on
  a rerun); `list`, `steer` and `cancel` act on a conversation's own background tasks (another's is
  `not_found`). A completed task carries its run's parts, and a background report brings them to the
  parent once.
- `agent.extension` (keyed): a component adds agent behaviour as a pi-durable extension (system
  prompt sections, hooks, tool wraps, tasks), from `@pikit/pi-adapter/extensions`; agents select
  them by name.
- `createObserver` (`agent.observe` from pi-durable's records), `driveSlice` / `nextWakeAt` for hosts
  that run in slices, `harnessEnv` (each tool call's `workspace` or `execution`), `modelsFrom`,
  `loginInteraction`.
- Subpaths: `./tools` (`defineTool`, whose tool returns `{ output }`, and Pi's own tools, with no
  replay: a component sets it), `./mcp`,
  `./execution`, `./node` (server only), `./providers/<id>` for every pi-ai built-in provider and
  `./api/<name>` for every lazy API (generated by `scripts/pi-providers.ts` at each Pi bump, checked
  against pi-ai; no barrel; Bedrock and Vertex server only), `./provider` (`createProvider`,
  `envApiKeyAuth`: a provider written in a project; `createAssistantMessageEventStream`,
  `isContextOverflow`, `isRetryableAssistantError`: one that answers through others), `./credentials`, `./wakeups`, and their `testing`
  suites.

### Components (`registry/`, copied into projects as source)
- Runtime and models: `runtime-pi` (resumes what is pending at start; with `wakeups`, drives runs in
  slices; after a storage error, opens pi-durable again by itself, with a backoff; model keys read through `secrets`; refuses to start an agent that names a coding tool with
  no environment, naming what to install), `provider-anthropic` (API keys on both targets, its login
  on a server), `provider-openai` (API keys on both targets, Sign in with ChatGPT on a server: a
  ChatGPT subscription), `provider-failover` (`failover/<chain>`: a chain of other providers' models;
  a model that fails before it answers, from a rate or usage limit, refused credentials or an outage,
  passes the request to the next and cools down; health per chain), `provider-openrouter` (`apiBase`), `provider-openai-compatible` (any endpoint that
  speaks OpenAI's API: `id`, `baseUrl`, the key's name, `models`), `provider-faux` (fake
  models for tests and trials: `faux/echo`, and `faux/scripted`, which calls a tool on
  `call: <tool> <json>` and shows the system prompt on `echo-system`), `credentials-file`.
- Channels: `channel-http` (both targets: on Cloudflare its Worker half calls the conversation's
  object, which admits the message and waits for the answer inside the call), `channel-telegram`
  (long polling, server),
  `channel-telegram-webhook` (Cloudflare: a Worker half and an object half, bot password and `/login`,
  self-registering webhook); both deliver through `startAnswerDelivery`, run a redelivered command
  once, and share their identical files (held by a test). The poller tries a failing update for 15
  minutes, never skipping past it, then tells its sender. `channel-google-chat` (a Chat app of your
  own, built as a Workspace add-on; one code on both targets: in process on a server, a Worker half and
  each conversation's object on Cloudflare): Google's ID token checked with WebCrypto, an answer in
  each message's thread, a conversation per thread or per chat (a setting with its dashboard section),
  "Thinking…" written into the answer as the model writes it, markdown as Chat text with tables, code
  and images as cards, photos to the model, text files in the text and other files in the workspace,
  quoted messages, spaces allowed before they are answered, several apps as instances, and the
  agent's questions as buttons and forms, answered once and closed by a reset. Routing:
  `router-basic`, `router-rules`.
  Delivery: `outbound-durable` (on `wakeups` on both targets: a retry is a timer on a server and the
  object's alarm on Cloudflare; transient failures never abandon, only an age of 24 hours does, also for a removed channel's pieces,
  which no transport sends).
- `channel-web` (server and durable, one code): a chat page at `/chat/` for people who are not
  operators, with accounts of its own (better-auth 1.7.7 over `storage.sql`, `CHANNEL_WEB_AUTH_SECRET`):
  email and password, a link by email, better-auth's built-in providers and any OAuth2/OIDC platform;
  who may sign up (`invite`, an allow list, `open`) decided in one hook for every method, a live
  setting; no unverified password. Each user sees only their own conversations (`web:<user>:<chat>`,
  built from the session: another's is `404` on every route), with images, the answer live as it is
  written (a projection of `agent.observe`, only for runs that took the user's message), stop, rename
  and delete; answers through `startAnswerDelivery` into its own table. Links only under
  `PIKIT_PUBLIC_URL` or a trusted host, rate limits by the server's client address, a per-user message
  rate, a CSP. The operator invites (a link shown once, emailed with `email.send`), resets, bans and
  removes users from the dashboard's Web users view or `pikit channel-web`, and sets sign-up in
  Settings, Web chat; last seen is kept through a ban. Its page is a UI project (`src/chat/`) made of
  the dashboard's shared pieces. On Cloudflare the accounts and the users' index are one actor's.
- Email: `email-ses` (SES v2 `SendEmail` signed with SigV4 over Web Crypto, checked against AWS's
  test vectors) and `email-resend` (Resend's `POST /emails`): `email.send` on both targets, with
  variables only (no SMTP, no SDK).
- Conversations and storage: `conversations-file`, `conversations-kv`, `storage-sqlite`, `storage-do`,
  `storage-kv-sql`, `secrets-env`, `secrets-workers`, `mailbox-local`, `wakeups-timers`,
  `actors-do` (mailbox, inbox and wakeups over one alarm; a stream is one RPC whose byte
  stream beats every `streamBeatMs` while it waits, so one nobody reads closes).
- `tool-ask-user`: the `askUser` tool asks one question (confirm, select, multiselect, text, date)
  and ends the run with it as a `question` part, never waiting; a channel that draws it shows buttons
  or a form, any other its fallback text, and the answer comes back as a message.
- Scheduled prompts (server): `scheduler-sql` declares and provides `scheduler` (jobs at a time or
  on a 5-field cron in a zone, in `storage.sql`, woken by `wakeups`; ticks at least once with their
  identity, a `skip` / `once` policy for missed ones; its suite in `conformance.ts`), `scheduler-admit`
  admits each tick into its existing conversation with `admitInbound` (sender `scheduler`, message id
  `scheduler:<job>:<tick>`), `tool-schedule` (`schedule`, `listSchedules`, `cancelSchedule`, the run's
  own conversation only) and `scheduler-routines` (cron prompts in `pikit.config.ts`, synced at start).
- Tools and execution: `tool-read`, `tool-write`, `tool-edit`, `tool-bash` (Pi's own), `tool-fetch`
  and `tool-websearch-brave` (their source in the component: the references for writing a tool),
  `tool-mcp` (remote MCP servers, with a deploy-time seed); each tool's `replay` is in its own source
  and a tool on `api.env` uses `execution` (checked by `registry validate`). `execution-local` (its
  commands run the image's plain git: no built-in, no token),
  `workspace-local` (a directory per agent under `execution`'s, or per channel of each agent with
  `per: "channel"`, with its variables and shell), `agents-folders` (each agent a folder of
  `src/agents/`, with its `SYSTEM.md`, channel texts and skills, and the skills catalog in `src/skills/`:
  `pikit agents` writes `src/extensions/agents.ts`, doctor fails while it is out of date),
  `execution-do` (files in the object's SQL, a shell without processes, `git`, `node` in QuickJS;
  pi-durable 1.0.3's environment: positional and directory readers, argv `exec`, no `watch`).
- Health: `health-registry` (server and durable): a degraded component, or a non-essential one down,
  makes the App `degraded`; an essential one (`essential` in config) down for `graceMs` (30 s) makes it
  `down`; a down verdict a restart did not fix doubles the grace (up to `maxGraceMs`, kept in
  `storage.kv`), which starts over after a calm period. Mark essential only what a restart can fix. It brings the dashboard's Health view (`view/`, the reference component with a view) and its
  route. `channel-telegram`'s bots report their polling: `degraded` after a failed `getUpdates`,
  `down` after 5 in a row.
- Self-improvement's gate, over `proposals`: `admin-proposals` (server and durable; on Cloudflare in
  both Apps), target-agnostic: the dashboard's Proposals view (state, checks, deploy; a page per
  proposal with its description, diff, checks and deploy; Approve at the head the operator read, Reject
  with a comment) and Settings → Self-improvement (each part the provider checks, the last deploy and
  rollback). `proposals-github` (durable): a pushed `pikit/self/*` branch's pull request opened for
  it, squash-merged or closed through GitHub's API, GitHub only through `repo.github`; failing, pending or
  missing checks refuse Approve unless overridden; it installs the project's CI,
  `.github/workflows/pikit-checks.yml` (typecheck, `bun test`, the Worker's dry-run bundle).
  `proposals-local` (server, nothing to set up): branches of a bare repository in the state volume,
  approvals recorded for deployment-docker's deployer. `pikit doctor` no longer calls a component
  whose only use is its routes unused on Cloudflare, where the Worker's host serves them.
- Subscription logins on Cloudflare: `credentials-do` (durable; both Apps) provides `model.credentials`
  from one object; pi-ai's `modify` runs under that object's per-provider lock, so an expiring OAuth
  token is refreshed once for every conversation, and a failed refresh is not retried for a minute.
  `pikit configure --login` logs in on the operator's machine and uploads the credential to its
  operator route (`admin.auth`); no route answers a credential. pi-ai's OAuth flows are bundled by
  `@pikit/pi-adapter/oauth-flows`. runtime-pi now only warns at start for a provider with no
  credentials when `model.credentials` is installed (a login can arrive while the app runs).
- GitHub on Cloudflare: `repo-github-app` (durable; both Apps, its connection in one object): the
  dashboard's Settings → GitHub creates a GitHub App in the operator's account from a manifest
  (private, no webhook; contents and pull requests write, checks and statuses read) and installs it on
  the bot's repository, two clicks, no token pasted anywhere. The callback's `state` is single-use,
  expires in 15 minutes and is bound to the operator and the browser that started it; the App's
  private key and secrets are sealed (AES-GCM, a key derived from `PIKIT_ADMIN_TOKEN` by HKDF:
  changing that token means connecting again); installation tokens for the repository alone are
  minted with an RS256 JWT (Web Crypto, GitHub's PKCS#1 key wrapped as PKCS#8) and kept until shortly
  before they expire. `repo-github-token` (server and durable) provides the same `repo.github` from a
  `GITHUB_TOKEN` secret and the repository (a setting), for CLI users. proposals-github uses only the
  contract. execution-do's `git` knows no provider: it pushes only to `proposals.remote()`, under its
  `branchPrefix`, with its `authorization()` (sent to no other remote), which rejects, saying why,
  when the credential cannot be had. extension-pikit-self tells the steward how to propose from
  `proposals.remote()`: the same steps on every target (clone, `git checkout -b pikit/self/<topic>`,
  commit, `git push origin pikit/self/<topic>`).
- execution-do's `git` behaves as real git for its subset: `clone`, `checkout -b` / `checkout`,
  `status`, `diff` (`--staged`), `add`, `commit -m` (what was added; `-a`), `log` (real git's
  format, the whole message; `--oneline`), `push origin <branch>`; anything else is not supported here. No pull request command: a pushed
  `pikit/self/*` branch is the proposal.
- `outbound-durable` implements `pending` (50 per page, at most 500); a piece cut by a crash records
  why it is sent again.
- Serving and operating: `server-bun` (`/health` answers `{ status }`, 503 when `health` says `down`; `/ready`;
  a request body up to 32 MiB by default, `maxRequestBodyBytes`, above the largest message the chat page
  or the dashboard sends: 4 images of 5 MB), `admin-auth-token` (operators by a bearer
  token from `secrets`, and browser sessions: a signed, expiring HttpOnly SameSite=Strict cookie,
  `x-pikit-admin` required on unsafe methods), `admin-api` (the operator's HTTP API under
  `/admin/api/*`: the composition, config values that look like secrets redacted; conversations from
  its conversation index, newest activity first, paged, on both hosts; a transcript, live events as
  server-sent events, on Cloudflare streamed from the conversation's object as on a server, not polled; conversations of the dashboard's own (`dashboard:<uuid>`) and the operator's
  follow-ups to another channel's, marked for the agent and never delivered to that channel; abort and
  reset; with an `outbound.queue`, what is not delivered yet and what settled; it serves the
  dashboard's built files at `/admin/` under a Content-Security-Policy, `index.html` for any page
  path), `log-events`.
- Delivery: `startAnswerDelivery` passes over a run every request of which is the dashboard's
  (`DASHBOARD_REQUEST_PREFIX`); a run that also took a user's message is delivered.
- Agent behaviour: `extension-house-rules` (rules from config as a system prompt section, listed tools
  refused by a `beforeTool` hook; the reference agent extension), of the kind `extension-`.
  `extension-pikit-self` (SPEC §6's self-knowledge, `pikit-self`): a section with a short guide to
  pikit and how each part of the agent is changed, the kit's docs linked at the project's
  `kit.commit`, and what runs now, read in-process from `APP_DESCRIPTION` (K13, which exempts it) and
  `agent.definition`, config secrets redacted; no tool. Only the steward may name it: the App does not
  start with another agent that does, nor (runtime-pi) with two stewards.
- Approvals of exact actions (server): `approvals-sql` declares the kind and capability `approvals`
  (its `contract.ts`, its suite `createApprovalsConformance`): an immutable action and its hash,
  idempotent by key, decided once by the proposer's approvers (`<channel>:<id>`, `<channel>:*`),
  expiry read with the App's clock, each approved action claimed at most once; one actor
  (`approvals-sql:approvals`) over `storage.sql`. `extension-approvals` (`extensions: ["approvals"]`):
  `request_approval` ends the run with a `question` part, an `inbound.normalize` stage records the
  answer as its channel authenticated the sender, and a `beforeTool` claim lets the exact approved
  call run once. `admin-approvals`: `/admin/api/approvals` to list and decide as `dashboard:<operator>`,
  the asking conversation told once (`approval-decided:<id>`).
- Memory (`features/memory.md`), a registry-declared contract, `memory` (kind `memory-`):
  `memory-sql` (server and durable) declares and provides it, one actor per person (`memory:<person>`,
  `actor.mailbox` calls; on Cloudflare the person's Durable Object), per agent and person, idempotent
  by id, a known credential's shape refused; its suite `createMemoryConformance` (also in workerd).
  `memory-recall` (server and durable): the `memory` extension, a stable section of the person's facts
  and conversation summaries, `remember` (replay safe by call id), `forget`, `recall`.
  `memory-summaries` (server): summarizes each conversation quiet for `idleMinutes` into its person's
  memory, from the answers feed with a cursor and one wakeup, once across retries and restarts,
  credentials redacted before the model and before keeping.
- Delegation: `tool-delegate` (server and durable): `delegate` hands a task to another of the project's
  agents in a child conversation, answered now (with its parts) or later as a message;
  `delegate_tasks`, `delegate_steer` and `delegate_cancel` for the tasks not waited for. What a
  delegated agent does belongs to the conversation it works for (`ConversationRef.origin`):
  extension-approvals asks and claims there (any conversation of that tree may use the approval, none
  of another's), memory-recall's person and tool-schedule's key are the origin's.
- Settings and live agents: `settings-store` (the settings components declare, validated against
  their schemas, served to the dashboard's Settings dialog; on Cloudflare one object keeps them) and
  `agents-live` (agents as data, created and edited in Settings, as `agent.directory`; with
  router-rules, routed to live).
- Sandboxes: `execution-gondolin` (server): each conversation's tools in a Linux micro-VM of its own
  (Gondolin over QEMU), no network but the hosts allowed, secrets the guest never sees.
  `execution-remote` (server and durable): the files and a real shell in a sandbox of a host running
  `execution-serve`, over HTTP, one per conversation.
- Deployment: `deployment-docker` (`up`, `down`, `restart`, `status`, `logs`; git in its image; with
  `proposals-local`, self-improvement's deployer as a second compose service started by the same
  `pikit up`, the only one with the Docker socket: it merges an approved head into `main`, runs the
  checks in containers without the socket, rebuilds and restarts the app, waits for `/health`, rolls
  back, and records each outcome; an approval on a server is the operator's decision, not a lock) and
  `deployment-cloudflare` (the Worker and one Durable Object per conversation running the project's
  two Apps; `up` waits for the new version on `/health`, then runs `afterDeploy` hooks, C8; while an
  object's App cannot start, a guard alarm wakes it again, from 30 s doubling up to 1 h, past
  Cloudflare's 6 retries). Its `wrangler.jsonc`'s `build.command` builds every UI project (the
  dashboard, a component's) before every bundle, whoever runs wrangler: a failed build stops the deploy;
  `wrangler dev` watches the Worker's sources and the modules those builds write, never `src/`.
  `deployment-docker` also adds the Compose file a component declares (`compose`) after its own, and
  runs `afterDeploy` hooks once the containers are healthy, with `PIKIT_PUBLIC_URL`.
  `deployment-celld` runs the durable target on your own machines with celld (self-hosted Durable
  Objects): the Worker and its objects, `pikit up | down | logs | status | dev`, a CI deploy script and
  the nodes' templates.
- Expose: `expose-cloudflare-tunnel` gives a server project a public HTTPS URL (features/completed/expose.md):
  `pikit expose` makes a remotely managed Cloudflare Tunnel, its routes (only the listed paths and
  `/health`; anything else is Cloudflare's 404) and its DNS record on your domain, and `pikit up` runs
  `cloudflared` beside the app; `status`, `quick` (a temporary tunnel for `pikit dev`) and `delete`.
  Its step of `pikit configure` asks the hostname and the paths (proposing the installed channels'
  `http.route` paths, never the dashboard's) and offers to create the tunnel at once, so `pikit add`
  then `pikit configure` leave it ready for `pikit up`.
  The Cloudflare API token is never stored (`.env` reaches the app), the tunnel's token is for the
  `cloudflared` service only, and a DNS record it did not make stops it.

### Dashboard (`registry/dashboard/`)
- A project's choice, not a component (SPEC §5): `src/dashboard/`, a shadcn/ui project of its own
  (Vite, React, Tailwind v4, pinned packages) over `admin-api`: sign-in with the operator's token once
  (a session cookie; the token is kept nowhere), the conversations newest first, one of them live (its
  transcript, the answer being written, the tools running), abort, reset, its cost, and the
  composition. It is a channel of its own: "New conversation" with one of the App's agents, and, in
  another channel's conversation, a follow-up whose answer stays in the dashboard. Polling and live
  streams pause while the tab is hidden or the operator is away, slower on Cloudflare. A view is a folder of
  `src/views/`, shown when the capabilities it declares are installed; Delivery is one (with an
  `outbound.queue`). A component brings its own view (`view` in `component.json`): `pikit add` copies it
  to `src/dashboard/src/views/<name>/` when the project has a UI, recorded as the component's. Its
  pieces, views and the components' views are shadcn items too (`@pikit`, `registry/ui/r/`, generated by
  `scripts/ui-registry.ts`): `shadcn add @pikit/<item>`. The skill `pikit-view` teaches an AI agent to add
  a view and its routes, and to prefer a new view to editing a base one.
- Its shadcn items split the helpers from the operator's client: `@pikit/lib-ui` (generic: `utils`,
  `format`, `theme`, `messages`, `activity`, `names`, `sounds`) and `@pikit/admin-client` (the admin API's
  client and the shell). The shared pieces (`bui`, `markdown`, `message`, `PromptBar`, `error-note`) need
  `lib-ui` only and take everything by props (a test keeps them off the admin client), so another UI
  project (channel-web's page) carries copies of them.
- `/admin/?settings=<id>` opens the Settings dialog at a component's section (repo-github-app's setup
  comes back there). The CSP lets a form post to `https://github.com` (repo-github-app's Connect).

### Presets
- `base` and its `telegram` alias (Docker on a server; conversations on `conversations-kv` over
  `storage-kv-sql`), `cloudflare`, `celld` (the same Apps on a celld fleet) and `base-cloudflare`
  (`--target durable`, storage only). Full presets include the dashboard; `cloudflare` and `celld`
  install no external channel unless selected. The first agent is Steward (`steward`), with
  `steward: true`. The wizard asks one or several agents: several opts into `agents-folders`,
  writes the prompt to `SYSTEM.md` and generates the registry once at creation. A preset is a
  list of `pikit add`s; its `choose` questions pick a channel (`multiple`: several at once), and its
  `features` are the components `pikit new` offers to add. The starter agent's prompt says where
  it is reached, and its model is one the preset installs; on a server it does not name `bash`,
  unless self-improvement is installed (`proposals-local`: the steward runs git and the tests).
  Self-improvement is a feature group on both targets (`--with admin-proposals`): with
  `proposals-local` on a server, with `proposals-github` and `repo-github-app` on Cloudflare; it brings the
  dashboard.
  Every preset that runs an agent installs `extension-pikit-self`, and the starter agent, the
  project's steward (`steward: true`), names it. Both `base` and `cloudflare` install `tool-fetch` and
  `tool-websearch-brave` (Brave's key optional), and the starter agent names them.

### CLI (`pikit`)
- A component may ship a UI project of its own (`component.json`'s `ui`: `{ source, target: "src/<name>" }`,
  channel-web's `src/chat/`): `add` writes it as the component's files (so `upgrade` merges it) and runs
  `bun install` in it, lists it where the project's `tsc` and `bun test` skip it, and `remove` takes it
  all away; `registry validate` checks its `package.json` `build`, `bun.lock` and the module its build
  writes. Every folder of `src/` with a `package.json` is a UI project: deployment-docker's `ui` stage
  and deployment-cloudflare's `build.command` build each one; `pikit dev` builds each at start on a server
  (wrangler's build command does on Cloudflare) and again when its files change.
- `new` (guided in a terminal: target, preset, channels, one or several agents, then optional
  features; full presets include the dashboard, and `--with` answers choices in a script), `add` (one or several names, one
  transaction), `remove`, `upgrade` (three-way merge
  of your edits from `pikit-bases/`; a kit behind the CLI is a plan of its own, shown in `--dry-run`,
  and `doctor` notes it), `configure` (secrets, generated tokens, model logins), `doctor`,
  `dev`, `up | down | restart | status | logs` (delegated to the installed `deployment-*`),
  `registry validate | generate | capabilities`. A registry's components may declare their own
  kinds and capabilities (`declares` in `component.json`); the kit's catalogue is the default.
  `validate` holds imports per file kind: what shipped files import is a `dependency` (with a
  `requires` range for a kit package), what only tests import a `devDependency`. It refuses a
  component other than `admin-*` whose shipped files name `APP_DESCRIPTION` (K13), a component whose
  shipped files read `pikit.target` or `ctx.target`, and `setup` that declares differently on two of
  its targets (K1). Outside the kit repository its messages say
  `pikit registry generate <dir>`.
- `pikit.json` records what each install wrote (files and hashes, npm packages, hooks, offers), read
  through a schema whose errors name the file and the field; `add` and `upgrade` share one
  transaction, so every change rolls back on failure and leaves a marker when interrupted. Offers install the one
  provider a component needs (`outbound.queue`, `storage.kv`, `wakeups`); it goes with that component
  unless another requires it. `remove` and `doctor` refuse a project that would answer nobody (a
  channel without a router, routes without a server), and print doctor's notes. Components may declare
  `configure.ts` and `doctor`, `beforeDeploy` and `afterDeploy` hooks, which run on the machine that
  configures or deploys, never in the app. `pikit add` installs a component's README beside its
  code (`src/pikit/<name>/README.md`).
- Component commands: a component declares `commands` in `component.json` (`pikit agents`), `add`
  records them in `pikit.json` (one owner per name; never one of the CLI's own), and `pikit <name>
  [args…]` runs the component's `command(io)` in the project, its arguments as typed; `pikit help`
  lists them. `doctor` says a component is missing from `pikit.config.ts` only when it is an app
  component (its `index.ts` has a default export), as `add` lists it. `pikit expose` is no longer the
  CLI's ("not built yet"): it is the installed `expose-*` component's command, and `expose` is a kind.
- `compose` in `component.json`: a Compose file of the component's own, recorded in `pikit.json` and
  run beside the app by `deployment-docker`; `registry validate` checks it is the component's and that
  the component runs on a server.
- `doctor` warns when a config value looks like a secret (pointing to `secrets`), and prints the
  config redacted.
- `configure` and `up` check credentials only for the model providers the agents name, and reach
  the deployment (Docker) only when one is missing here; `dev` checks this machine's. A provider's key
  name comes from its component's manifest, and a login is offered only where pi-ai has one. A
  login introduces itself as `pikit` and names its installation by a UUID kept in `.pikit/device-id`
  (Sign in with ChatGPT needs one).
- `pikit new` on a server makes the project a git repository on `main`, everything committed (without
  git it says so and goes on).
- `pikit new` copies the skills for AI agents (`.agents/skills/`) into every project, with where the
  kit is written in (this machine's checkout, and GitHub at the project's kit commit; the project's
  README says so too), and leaves a
  registry of the project's own (`registry/`) and the dashboard (`src/dashboard/`) out of `tsc` and
  `bun test` (`bunfig.toml`); `lib` is ES2023. Its `.gitattributes` marks the dashboard's built
  module generated (collapsed, `-diff`).
- `pikit new --ui` (and the guided path's features step) and `pikit ui on | off`: the dashboard and what it
  needs (`admin-auth-token`, `admin-api`), or neither; `off` refuses to lose your edits or your own
  views without `--force`. `pikit.json`'s `dashboard` records its files and `pikit-bases/` keeps them,
  so `pikit upgrade` (without names) merges its new version with your edits. `deployment-docker`'s
  image builds it in a stage of its own.

### Installer and templates
- `installer/install.sh`: from an empty server to a running agent (Docker), or `--durable` for
  Cloudflare. `scripts/template.ts` makes the "Deploy to Cloudflare" Telegram template from
  `pikit new` itself, with self-improvement dormant (`admin-proposals`, `proposals-github` and
  `repo-github-app`): GitHub is
  connected after deploying from the dashboard's Settings → GitHub, never in the button's form.

### Docs and verification
- `MANIFESTO.md`, `SPEC.md` (what must hold), `IDEA.md`, one design note per feature in `features/`,
  and the upstream proposals to Pi in `docs/upstream/`.
- `.agents/skills/pikit-component`: how an AI agent writes a component (contract, or one of its own
  with `declares`; reference; durability through contracts, `startAnswerDelivery`, actor calls; suite;
  `registry validate`, `pikit add`). `.agents/skills/pikit-extension`: agent behaviour as an
  `agent.extension` (sections, hooks, documents, tools, testing with the scripted faux model).
- `features/memory.md` describes memory as built (memory-sql, memory-recall, memory-summaries) and
  stays the worked example of a feature of its own kind: a registry-declared contract, an actor per owner.
- `bun test` (every package and component), the workerd lane (`bun run test:workerd`: the Cloudflare
  components in real Durable Objects, eviction mid-run included), and `PIKIT_E2E=1` end-to-end tests:
  a project made by `pikit new` answers a message, on a server and in workerd.
- `tests/acceptance/team-bases.test.ts`: delegation, approvals, the scheduler and memory composed in
  one App that restarts mid-flow (a background delegation, a payment approved in the coordinator's own
  conversation, paid once by a scheduled prompt); and through the origin, a delegated worker's approval
  reaches the chat, is refused to a non-approver and unusable from another chat's tree, its memory is
  recalled from that chat only, and its scheduled prompt comes back to the chat once.

# channel-web

People who are not operators talk to the assistant from a web page, `/chat/`, with accounts of their
own: they sign in with an email and a password, a link by email, Google, GitHub or any OAuth2/OIDC
platform, see and continue only their own conversations, watch the answer as it is written, attach
images and files and stop a run. Which conversations they see, by which title and in what order, is
`conversations.directory`'s: the chat is one view of it, the dashboard another, so a title, an archive
and a delete are the same in both ([features/completed/conversation-directory.md](https://github.com/ajarellanod/pikit/blob/main/features/completed/conversation-directory.md)). A conversation reads as the dashboard's (the same JSON: a transcript of
pi-ai messages and `agent.observe`'s live state), cut to what the operator lets users see (thinking,
tools, the Context panel); the operator may let them pick an assistant, and they search their
conversations by title. With a project store (`projects`) they work in projects shared with other
users: each project's page has its context (instructions, documents), files, memory, members, chats and
History, and its chats share what the App keeps for the project's space ([features/projects.md](https://github.com/ajarellanod/pikit/blob/main/features/projects.md)). A
chat made in no project is in its user's personal space (`web:<user>`): their chats of no project
share its memory and saved files, and no one else's do. They
type the commands the operator lets them (`/rules`, `/prefs`). The operator invites, bans and removes them from the dashboard. The operator's
dashboard (`/admin/`) stays as it is: nothing of it in the users' page.

- **Provides:** `http.route`: the chat API (`/chat/api/*`, `api.ts`), better-auth's routes
  (`/chat/api/auth/*`), the page's files (`/chat/*`), and the operator's routes over the users
  (`/admin/api/channel-web/*`, `admin-api.ts`) and, with an `artifacts` provider, over every artifact
  (`/admin/api/artifacts*`, `artifact-admin-routes.ts`). A stage of the `conversation.describe` pipeline: who a
  conversation is with, for the dashboard: its user's name (else email) and email, the user and chat
  ids, and a link to the Web users page showing that user (`/channel-web?user=<id>`, which the view
  opens searching for them). On Cloudflare the conversation's object reads the user with one call to
  the accounts actor.
- **Requires:** `secrets`, `conversations.registry`, `agent.runtime`, `agent.observe` (the live
  view), `agent.submissions` (answers, and the states of messages whose run's end no event brought),
  `storage.kv` (the delivery cursor), `storage.sql` (accounts, transcripts, the commands typed, the keys
  started over; the former projects' table until it is carried over), `conversations.directory` (the
  lists, titles and states of conversations, and who may see each: conversations-directory, on both
  targets; in the Worker its Worker half). A router (`router-basic`) picks the agent.
- **Uses, if installed:** `outbound.queue` (answers stored before they are written), `wakeups`
  (delivery on a Durable Object), `settings` (sign-up, visibility and the agents users may pick change
  live), `agent.definition` / `agent.directory` (the agents users may pick, described), `email.send` (verification,
  "forgot password", magic links, invitations by email), `admin.auth` (without it, the operator's
  routes answer `404`), `actor.inbox` / `actor.mailbox` (Cloudflare), `agent.command` (the commands
  users may type, `commands`), `workspace` or `execution` (where a
  file a user attaches is written: "Files" below; without either, the page offers images only).
  For projects ("Projects" below), where the routes run (the default half on a server, the Worker's
  half on Cloudflare: each store's Worker half gives it there): `projects` (the project store: without
  it there are no projects), `space.files` (a project's Files), `memory` (its Memory: memory-sql's
  contract, `contract.ts`, an identical copy), `principals` (a person's other identities; a member
  named by a directory's email), `document.convert` (a document from a PDF or an Office file).
  `artifacts` adds the library, editor and sharing routes ([below](#artifacts-optional)).
- **Targets:** `server` and `durable`, from one code (below).
- **Installs to:** `src/pikit/channel-web/`; with a UI, its view and Settings section to
  `src/dashboard/src/views/channel-web/` and `src/dashboard/src/settings/channel-web/`. Adds the command
  `pikit channel-web`.
- **npm dependencies:** `better-auth` (1.7.7, `better-auth/minimal`, no Kysely), `typebox`.

## Environment

| Variable | | What |
|---|---|---|
| `CHANNEL_WEB_AUTH_SECRET` | secret, required | What sessions are signed with: at least 32 random characters (`openssl rand -base64 48`). Never the admin token. Changing it signs every user out. It refuses to start without it. |
| `PIKIT_PUBLIC_URL` | needed to serve the chat publicly from a server | The chat's public origin (`https://chat.example.com`): every link (an email's, an OAuth redirect URI, an invitation) is made under it. Absent, a server answers sign-in and makes links only at a loopback host (`localhost`, `127.0.0.1`, `[::1]`): any other `Host` is `400 public_url_required`, since a client writes it (it says so at start). On Cloudflare, absent, the Worker's own host (Cloudflare routes by it). |
| `CHANNEL_WEB_<ID>_CLIENT_ID`, `_CLIENT_SECRET` | secret, per provider | For each id of `signIn.social` (`google` → `CHANNEL_WEB_GOOGLE_CLIENT_ID`; `-` becomes `_`). |
| `CHANNEL_WEB_OIDC_<ID>_CLIENT_ID`, `_CLIENT_SECRET` | secret, per platform | For each `signIn.oidc` entry. |

A configured method whose variables are missing refuses to start, naming them (never a value). Each
provider's console takes the redirect URI `<origin>/chat/api/auth/callback/<id>` (Google, GitHub, an
OIDC platform alike).

## Config

```ts
"channel-web": {
  name: "Ada",                                   // the page's title
  signIn: {
    password: true,                              // email and password (default)
    magicLink: false,                            // a link by email: needs email.send
    social: ["google", "github"],                // better-auth's built-in providers
    oidc: [{ id: "corp", name: "Corp SSO", discoveryUrl: "https://sso.example.com/.well-known/openid-configuration" }],
  },
  signUp: { mode: "invite", allow: [] },         // invite | allowlist ("ana@x.com", "@company.com") | open
  sessionCacheSeconds: 300,                      // how long the signed cookie vouches without a database read
  inviteTtlHours: 72,
  heartbeatMs: 15000,                            // a comment on idle live streams
  messagesPerMinute: 20,                         // a user's messages a minute, all conversations: 429 past it
  trustedProxyHeaders: [],                       // e.g. ["x-forwarded-for"]: only behind a proxy that sets it
  visibility: { thinking: false, tools: "names", context: true }, // what users see (below)
  agents: [],                                    // the agents users may pick for a new chat; none: the router decides
  commands: "user",                             // the commands users may type in a chat: "user" (default), "all", names, or [] for none
}
```

`signUp`, `visibility` and `agents` are also settings when `settings` is installed (the dashboard's
Settings, Web chat): the operator changes them live, read at each request; the config's values are
their defaults.

**`visibility`** is what users see of a conversation, applied to every transcript entry and live event
when they are read (`visibility.ts`; a change applies to history too):

| Value | Shows | Never |
|---|---|---|
| `thinking: false` (default) | | the model's thinking (blocks, deltas, signatures) |
| `thinking: true` | the thinking blocks | their signatures |
| `tools: "none"` | | any tool call, result or event (an answer made only of tool calls is left out) |
| `tools: "names"` (default) | a call's name, its result's `isError`, the live tools by name and status | arguments, output, a result's content |
| `tools: "full"` | arguments, output, results' content | a result's `details` |
| `context: true` (default) / `false` | whether the page shows the Context panel (images sent; sources with `tools: "full"`) | |

Whatever it says, never: a system prompt, the user's message as the runtime holds it, an operator's
messages or the runs only they started, usage or cost, a model's or provider's name, the provider's
error text (a failed answer says so plainly).

**`agents`**: names of `agent.definition`s or live agents (`agent.directory`). `ChatConfig.agents` lists
those that are agents now (a live one with its description); `POST /chat/api/conversations` takes one
of them (`agent`, else `400`), and the conversation is made with it (`conversations.registry.resolve`
before `admitInbound`): routing still allows or denies the message, and the conversation keeps it. A
conversation says its `agent` only when it is one users may pick. The page's picker starts on the one
Routing chooses for the user's new chat (`ChatMe.suggestedAgent` in `GET /chat/api/me`: a dry run of the
App's `route.resolve` over a new chat's first message, nothing dispatched or made; said only when it is
one offered), else on the first: Routing's rules for `web` pick the assistant offered first, and a user
may pick another. The dry run assumes `route.resolve`'s stages have no side effects (router-basic's and
router-rules' read and decide; a project stage that counts what it routes counts it too).

**`commands`**: the App's `agent.command`s users may type in a chat (`/name args`): `"user"`, by name,
or `"all"`. The default, `"user"`, is the commands made for a chat's users (`audience: "user"`:
memory-recall's `/rules` and `/prefs`, acting only on the user's space and preferences): this chat is
for end users, who may sign themselves up, and an operator's command (admin-api's `/name`, a reset, a
deploy; any that says no audience) acts on the conversation or the App with no check of who typed it.
Name one only if it is safe for anyone who can sign up; `"all"` only when every user is trusted. A name the App has no command of is left out (`ChatConfig.commands` lists those
there are); a command not allowed goes to the agent as text. Read where the conversations are (on
Cloudflare the objects' App, the default one). A command for some agents only (`agents`: a project's
prompt template is for the agents that have it) is listed with those of them users may pick
(`ChatCommand.agents`; an agent they may not pick is never named): the page's "/" lists it only in
their chats (in a chat whose assistant is not one they may pick, every command), and typed in another
agent's chat it is refused (`failed`, `/name is not a command of the agent "<agent>"`).

## What the operator does

The operator's routes (`/admin/api/channel-web/*`, `admin-api.ts`) answer only with an `admin.auth`
installed (`admin-auth-token`). Three ways in, the same routes behind each:

- **The dashboard's Web users view** (`view/`, installed to `src/dashboard/src/views/channel-web/`
  when the project has a UI; shown while `admin.auth` is provided): every user (name, email, how they
  sign in, created, last seen, state: active, invited, banned; last seen is the user's own, written at
  each sign-in and at most once per `sessionCacheSeconds` of use, so a ban or "sign out everywhere" keeps
  it, and someone who came once is never "invited" again), 20 a page with "Showing 1–20 of 57" and the
  pages under the table, a search (name, email or id) and filters by state, each with its count; the
  search, the filter and the counts are the server's (`GET /admin/api/channel-web/users?limit&offset&state&q`
  answers the page, `total` and `counts`), so they cover every user, not a page. Each row's actions
  (its "..." menu, `ActionsMenu`):
  Invite (an email, a name if you like), a password-reset link (an invited user who never came: a new
  invitation instead), Ban / Unban, Remove (behind a confirmation; a ban's latency is under "Ban
  latency" below). A link is shown once, on one line with a Copy button. It uses only the primitives the
  base dashboard ships. `view/admin-api.ts` is an identical copy of the component's (a test checks).
- **Settings, Web chat** (`settings/`, while `settings` is provided): who may make an account
  (`signUp.mode`: invited only, an allow list, anyone) and the allow list (`ana@example.com`, or
  `@example.com` for a whole domain); what users see (Thinking, Tools: None, Names or Full, Context);
  the assistants users may pick (a switch per agent of the App), with a line saying how the picker
  starts (on the one Routing chooses, else the first; with none picked, Routing decides). It stores
  only what differs from the config's values.
- **`pikit channel-web`** (the component's command, `command.ts`), from the project's directory:

  ```sh
  pikit channel-web users                           # id, email, name, sign-in methods, created, last seen, state
  pikit channel-web invite ana@example.com --name Ana
  pikit channel-web reset ana@example.com           # a user's id or email
  pikit channel-web ban ana@example.com             # unban, likewise
  pikit channel-web remove ana@example.com          # asks first; --yes without a terminal
  ```

  It signs in with `PIKIT_ADMIN_TOKEN` (the environment, or `.env`) and talks to `--url <origin>`,
  else `PIKIT_PUBLIC_URL`, else this machine's App (`pikit dev`: `http://127.0.0.1:8787` with
  deployment-cloudflare, else server-bun's port, 3000 by default). Behind `pikit expose`, the public
  URL serves only the paths it exposes: pass `--url http://127.0.0.1:3000` to reach the App itself.

**A link is shown once.** An invitation or a reset link is in the dialog (or the command's output)
that made it, with whether it was emailed too (`email.send`) and until when it works
(`inviteTtlHours`); never in the list, a log or the API again. Anyone with it can set the password:
send it over a channel you trust. Without `email.send`, sending it is yours. It names the account's
email (`&email=`), which the page shows read-only and signs in with once the password is set.

## What it guarantees

- **Links under a trusted origin.** Every absolute URL the accounts make (an email's link, an OAuth
  redirect URI, better-auth's trusted origin, an operator's invitation or reset) is under
  `PIKIT_PUBLIC_URL`, or without it under the request's own origin only when that is trusted: a
  loopback host on a server, the Worker's host on Cloudflare. A request with another `Host` is `400`
  before anything is made (`accounts/links.ts`, `linkOrigin`): no reset or magic link ever goes out
  under a host a client chose.
- **Client addresses.** better-auth's rate limits (sign-in, sign-up, links) count by the address the
  server saw (`x-pikit-client-address`, `http.route`): a client's `x-forwarded-for` changes nothing.
  Behind a proxy every request has the proxy's address and they share one count: name the header the
  proxy sets in `trustedProxyHeaders` (`x-forwarded-for` when it sets one address, `cf-connecting-ip`
  behind a Cloudflare tunnel), never one a client can reach the App without.
- **Per-user rate.** At most `messagesPerMinute` messages a user a minute, every conversation together:
  past it `429 rate_limited` with `retry-after`, before the body is read. In memory: the App's on a
  server, the accounts actor's on Cloudflare (the Worker asks it before each message). A restart or an
  eviction forgets it.
- **No unverified password.** With `email.send`, a password sign-up's password is random (the page
  asks none) and the confirmation email is a link that sets the first one; setting a password with a
  link verifies the email. Someone who signs up with another person's address never holds a password
  that works once its owner comes (by that link, a magic link or a provider). Without `email.send` no
  address is verified: a provider never links to such an account (better-auth's rule), and an operator
  removes a squatted one.

- **Isolation.** A conversation's key is `web:<user id>:<chat id>`, the chat id a UUID the server
  makes. Every route builds it from the session's user and the path's chat id (with `?user=`, another
  member's chat of a project), in one function (`openChat`, `routes.ts`, over `keyOf`), which asks
  `conversations.directory`'s `access` with the session's viewer (`{ kind: "people", principals }`,
  `directory.ts`) before anything else: a chat the user may not see is `404` on every route, as one
  that never existed, and its object is never called (tested adversarially on both targets' code
  paths). The user's own key the directory shows nothing of yet (a new chat, before its first activity
  is recorded: on Cloudflare the directory hears it after a flush) is theirs: its App says whether it
  exists (`404` for a key never made, or started over). Only its author writes in a chat or stops its
  run (`403` for another member).
- **Projects** (with `projects`; `project-routes.ts`, the routes in `api.ts`): the project store's, not
  this channel's. Every project route builds its caller from the session (`{ kind: "people",
  principals }`: `{ channel: "web", id, name }` first, then `principals.of` when given) and an author
  from it (`{ kind: "person", principal }`), never from the page's words; finds the project's space with
  `locate(id)`; and lets the store decide. A non-member, a missing or removed project are `404` alike,
  with nothing read or written; an owner's act by a member `403`; a write over a newer version `409`; a
  restore past retention `410`; past a bound or a credential's shape `400` (never echoed; a file past
  its size `413`). `space.files` and `memory` check no person: their routes ask `projects.roleOf` first,
  and a non-member is `404` before anything of them is read or written (tested by recording every call
  of their doubles). A document converted from a file (`document.convert`) is read only after that
  check too.
- **Collaborative, as the store says**: any member changes the name and description, instructions
  (over a version: another member's newer one is `409`, never overwritten), documents (core or
  reference; from text, an uploaded file, or a saved file, its source kept), files, the rules and notes
  of the project's space (active at once: nothing waits in a project; a rule's id is its words',
  memory's `memoryItemId`, so the page's, `/rules`' and `project_rule`'s are one rule), links, adds people by email (a
  user of this chat, verified when the App sends email, or a person `principals.find` knows; never an
  address from outside) and restores. The owner alone sets the project's agents (only among those
  users may pick: a project never opens an agent the operator did not offer), archives, removes,
  hands it over and removes others. A project with chats is not removed (`409 not_empty`): archived.
- **History** (`GET .../history`): the project's log, its space's memory's and its files' merged newest
  first, one log's entries always in its order (a k-way merge by time), with a cursor that keeps each
  log's place: paging gives every entry once (tested against the three logs' union). Undo is `POST
  .../history/:log/:n/restore`, through the store that holds the entry, by its rules (the project's own
  record and members: the owner's). No route edits or deletes an entry.
- **A chat in a project** is made only by a member, in a project not archived (`403`), with an agent
  the project allows when it names some (its first when the page picks none; another `400`), in the
  project's space (`Project.space`, recorded with the key's first resolve, for good). A message in it
  goes only while its author is a member, the project is not archived and its agent is still allowed
  (`403`, nothing dispatched). Every member lists the project's chats (`.../conversations`: the
  directory lists them to the project's members, the project store's stage of `conversation.audience`
  granting its space) and reads another's transcript (`?user=<its author>`), cut by the policy as their
  own; only its author writes in it. The project's owner renames and archives another member's chat
  for everyone, never deletes it; a member does neither; anyone hides one for themselves. A project's
  chat count is the directory's `count` (every member's, listed); one with chats, archived ones too, is
  not removed.
- **A chat's notices** (`GET .../conversations/:id/notices`): the entries of the three logs whose author
  worked in this chat (`by.conversation` is its key: an agent's note, rule, file or link, its author's
  `/rules`), with those undone since said so: the page shows "Added to the project" under the answer
  that made it, with Undo, whatever the model said.
- **Files downloaded** (`GET .../files/:name`) are attachments with `nosniff` and a sandboxing CSP,
  never shown in the page's origin (a file is anyone's upload).
- **The former projects** (this channel's `channel_web_projects`, from before the project store) are
  carried over at the first project request, by a trusted call (`{ kind: "component", name:
  "channel-web" }`): each with its id, its space `web:<user>:project:<id>` (so its chats keep their
  memory and files, its pending rules pending), its name and its user as owner; each row dropped once
  made, the table once empty. Idempotent: a project the store has (a run cut after its create) is left
  as it is. Without a project store nothing moves. On Cloudflare the accounts actor does it (the table
  is its), asked once by each Worker.
- **A user removed** by the operator: each project they own goes to its oldest current manual member
  (else is archived), and they leave every project (as the operator; logged, never failing the removal).
- `GET /chat/api/conversations?project=<id>` lists the user's own chats of a project they are a member
  of, `?project=none` those of none.
- **Commands typed in the chat** (`commands`) go through `admitInbound` with the commands allowed: a
  `/name args` naming one is routed like any message (a denied user runs nothing: `403`), runs in its
  conversation with the user as sender (`{ channel: "web", id }`), and is never dispatched: nothing of
  it is in the transcript or the live view. The answer says what came of it (`ChatSendResponse.command`:
  `ran` with the command's note, `failed` with why), which the page shows as a quiet note. **At most
  once by request id**: the conversation claims the request id before the command runs
  (`channel_web_commands`, in its object on Cloudflare); the same id again is a `duplicate` that answers
  the outcome kept (`unfinished` while it runs, or when it never finished: a crash, then it is never
  run again). A refusal drops the claim. A first message that is a command makes the chat, empty and
  titled `New conversation` (the command ran there, in its project's space): read by its id, listed
  once a message reaches it, titled by the directory's titler after its first answer. Logs say the command's name and outcome, never its arguments or note.
- **Sessions.** Every `/chat/api/*` route but `GET /chat/api/config` and `/chat/api/auth/*` needs a
  user's session (`401`). A route that changes something also needs `x-pikit-chat: 1` (`400`): a page
  of another site cannot send it. Cookies `pikit_chat.*`, path `/chat/`, `HttpOnly`, `SameSite=Lax`,
  `Secure` on https. A chat session never opens `/admin/api/*`, an operator's credential never opens
  `/chat/api/*`. better-auth's origin and CSRF checks are on (said in its config, never left to its
  default, which turns them off under `NODE_ENV=test`): a request to `/chat/api/auth/*` carrying the
  cookies whose `Origin` (else `Referer`) is another site's is `403`, on a server and through the
  Worker's forwarding alike.
- **Ban latency.** A ban or a removal revokes the user's sessions at once, but a session already
  vouched for by its signed cookie cache stays good until the cache expires: at most
  `sessionCacheSeconds` (5 minutes by default). Set it lower, or `0`, for an immediate effect at the
  cost of a database read (on Cloudflare a call to the accounts actor) per request.
- **Cache renewal.** Once the cache expired, a route reads the session from the database (on
  Cloudflare one call to the accounts actor) with better-auth's own `getSession`, and sends back the
  renewed cache cookie it set (`Accounts.user` returns the user and those `set-cookie` values; the
  accounts actor's answer carries them to the Worker): one read per browser per `sessionCacheSeconds`,
  not one per request. Renewed only after a real database read: better-auth's `refreshCache` (which
  re-signs the cache without reading) stays off, so a ban or a removal still takes effect within
  `sessionCacheSeconds`. (Done on the server, not by the page polling `/chat/api/auth/get-session`: no
  timer, and every route renews it, the live stream included.)
- **What a user sees** of their conversation: their own messages, and what the runs that answered
  them wrote, cut by `visibility`. The sender of each message is `{ channel: "web", id: <user id> }`,
  so roles by actor see a user, not an operator. An operator's follow-up from the dashboard
  (`dashboard:` request ids) and a run only such follow-ups started are never stored for the user nor
  streamed (only that a run goes: the live value's `busy`).
- **History.** A run that answered one of the user's messages is stored whole when it ends
  (`agent.settled`, `agent.failed`): `AgentResult.messages` (the assistant's, with thinking and tool
  calls, and the tools' results; never the runtime's user or system messages), in the turn of the
  newest user message it answered, after what that turn holds. A run that answered none (a scheduled
  prompt's, `scheduler:` requests) is read after the run before it, and before a message sent while
  it went. An aborted or failed run keeps what it wrote. Its end heard twice
  (a restart re-announces it) stores it once. The transcript (`GET .../transcript`, newest first,
  paged, at most 1 MiB of stored JSON a page) is the user's messages (`{ type: "image", url, mimeType }`
  for each image: `GET .../messages/:messageId/images/:n`, the owner only, its type, `nosniff`, cached
  privately; image bytes are read one at a time, never in a page; `{ type: "file", name }` for each
  other file, its name alone) and those messages, each its own entry.
- **One id per entry, live or read.** A user's message's id is its request id; a run's message's is
  `<the run's first request>#<hash of the message itself>` (its role, time, tool call id, blocks' text
  and ids: `entries.ts`). The live view announces each message the run writes (an `entries` event)
  with that id and in that form, and the transcript reads it so later: a view merging them by
  id never shows one twice nor swaps one for another when the run ends.
- **A message sent while a run goes waits out of the transcript** and of the live view until that run
  ends (its messages are stored only then); then it is announced (`entries`) after them. The
  page shows it as sent meanwhile.
- **Live view** (`live.ts`): state, in admin-api's shapes. `live` events carry `ChatLive` (`api.ts`),
  the user's projection of `agent.observe`'s `ObservedLive`, sent whole first (`["r", value]`) and then
  as the JSON ops that change it (Chord's vocabulary: a streamed answer costs its new text): whether a
  run goes (any run), and only for a run whose requests include one of the user's (a `web:` request id)
  the answer being written, the tools (call id, name, status, output) and why it ended without an
  answer (the runtime's word, never its error's text). A run that answers both the user's message and
  an operator's follow-up is the user's. It fails closed: a run with none of the user's requests shows
  only that it goes, and a failure of a run the view never saw is not shown. `entries` events carry the
  user's messages admitted or released and the messages a run of the user's wrote, with the
  transcript's ids, before the change that ends the answer they hold; never a runtime's own entry, a
  system prompt, usage or cost. `transcript`: something stored changed (a run's messages, a message's
  state): read the transcript again. The routes cut it by the policy by projecting the whole value
  (`visibility.ts`'s `projectLive`) and sending the ops between one projection and the next: nothing
  hidden passes in an op.
- **Messages** go through `admitInbound` (the router, `inbound.normalize`, duplicates by request id),
  with their images (at most 4 PNG, JPEG, WebP or GIF, 5 MB each; 1 MB in all on Cloudflare; the body
  at most what those and the text need, `maxBodyOf`). The
  page may name its request (`web:` then 1 to 118 of `A-Z a-z 0-9 . _ ~ : -`): sent again, it runs
  once. A first message sent again reaches the same conversation (its chat id comes from the request
  id). A refusal is the route's status (`403` denied, `422` a stage halted it, `500` no router); a
  runtime that cannot take it now is `503`, and the page sends it again. A user's message is
  `pending`, then `answered`, `failed` or `aborted` when its run ends (from `agent.settled` /
  `agent.failed`, and from `agent.submissions` when the page reads a message whose run's end no event
  brought).
- **Files** (`ChatSendRequest.files`, the page's "Add files", offered when `ChatConfig.files`: a
  `workspace` or `execution` is installed): any type, at most 10 files of 10 MB, 25 MB in all (20 MB
  on Cloudflare, where the message crosses to the conversation's object in one call of at most 32 MiB
  of base64; the body bound `maxBodyOf` counts them), `400`/`413` past a bound. Every one is written
  to the conversation's workspace before the message is dispatched (`@pikit/pi-adapter`'s
  `collectAttachments` and `writeAttachments`, the protocol every channel shares), as
  `attachments/<request id>/<safe name>`, none shown inline; the agent's text names each path (the
  user's own text is what the transcript keeps). The stored message keeps the files' names only: no
  bytes in the channel's table, the transcript or the live view. Sent again with the same request id,
  the same paths are written. A write that fails refuses the message: nothing dispatched or stored,
  `503`, and the page sends it again. Without a workspace (an API client sending files anyway) each
  is named to the agent as not kept. With execution-do the files are in the object's SQL (1 MB rows);
  converting a PDF needs a real shell (`execution-remote`). How long they are kept is the
  workspace's (`retentionDays`).
- **Answers also take the channels' path**: `startAnswerDelivery` (with `outbound.queue` when
  installed) writes a completed run's answer into the channel's table only for a run none of whose
  messages are stored (its end never heard here: after waiting a second for it), at least once, stored
  once, delivered after a restart or an eviction; the run's messages, stored later, replace it. A
  piece's run is named by the conversation's id, whatever request started it (`runOfPiece`).
- **One title, the directory's.** A conversation's title is the same in the chat and the dashboard:
  its first message as the user wrote it (`title(first)`, given by the conversation's App when it is
  admitted; the directory cleans it: its first line, no label, quotes or end punctuation, a capital
  first, at most 60 characters), then a model's (the directory's titler, after its first answer), then
  a rename (`PATCH .../:id`, for everyone, `may.rename`: its owner, a project's owner), which always
  wins. A chat with none yet (its first message a command, or images only) shows `New conversation`.
  channel-web has no titler of its own and gives no `/name`.
- **Search**: `GET /chat/api/conversations?q=` lists the user's own conversations whose title (or
  their own name for it) holds `q` (any case, accents too; `%` and `_` are characters), paged, the
  directory's.
- **Lists are the directory's** (`list` with the session's viewer, `owned`, channel `web`), newest
  activity the user sees first (never an operator's follow-up), with its cursor: listed, archived for
  everyone (`?archived=1`) or hidden by them (`?hidden=1`). A conversation is listed once a message
  reached it: a chat whose only message was a command is read by its id until then.
- **Archive for everyone** (`POST .../archive`, `.../unarchive`, as `may.archive` says: its owner, a
  project's owner; `403` otherwise) lists it apart in every view; new activity people see lists it
  again. **Hide for me** (`POST .../hide`, `.../unhide`, anyone who sees it) lists it apart for this
  user only, until new activity they see. **Read** (`POST .../read`) marks it read up to now: `unread`
  counts others' activity after it (its assistant's answers; never their own messages).
- **Delete for everyone** (`DELETE .../:id`, `may.delete`: its owner; never a project's owner) takes it
  from every view and resets its key (`conversations.registry.reset`, in the conversation's App): the
  App clears the key's transcript and remembers the key started over (`channel_web_resets`), so every
  route is `404` for it until a first message starts a chat there again. Nothing of the runtime's is
  deleted. Removing a user takes their sessions and accounts, and deletes their chats for everyone
  (the channel's own viewer); the runtime keeps them. An operator's reset of a web conversation ends
  its chat the same way.
- **No transactions in the accounts.** `storage.sql`'s transactions run statements only, and
  better-auth hashes passwords and calls our email sender inside its own, so its multi-step writes run
  one statement at a time (`accounts/adapter.ts`): a crash between two leaves a user who can sign in
  again or be removed, and an invitation whose link was not made yet is sent again.
- **Logs** carry user ids, chat ids, request ids and operator ids: never a message's text, images or
  files, a link or a token.

## Two targets, one code

In `start`, `actor.inbox`'s `scope` says where it runs:

- **A server** (`"all"`, or no `actor.inbox`): the default export does everything in the App: the
  routes, the accounts (better-auth over the App's `storage.sql`), the store (`channel_web_entries`),
  delivery; the directory is the App's `conversations.directory`.
- **Cloudflare** (`"one"`): the default export goes in each conversation's Durable Object, which
  admits the Worker's messages, answers its calls about this conversation (`calls.ts`), keeps its
  transcript, stores what its runs wrote and gives the directory its first title. A message costs no
  call to any index: the directory's recorder hears the runtime's events there. One object,
  `channel-web:accounts`, holds the accounts, and answers the Worker's `channel-web.auth.*` calls
  (`wiring.ts`) and the migration of the former projects (their table is its). Every object registers
  those handlers (one class), but only `channel-web:accounts` answers them: any other refuses
  (`no_handler`). The Worker's half (`export const worker`, config key `channel-web-worker`) serves the
  routes: `conversations.directory` (its Worker half) for the lists, the titles, the states and who may
  see a chat, a call to the conversation's object for what it holds, live events a stream from the
  object, better-auth's routes forwarded as JSON with every
  `set-cookie`, and the session from the signed cookie cache when it can (no call), else a call. The
  page's config (`GET /chat/api/config`) is the accounts actor's (`channel-web.config`, kept 10 s in
  the Worker): its sign-in methods, its live settings (sign-up mode, visibility, the agents users may
  pick), and whether its App sends email, so `email.send` goes in the default App only (the accounts
  actor sends), never in the Worker's. The Worker cuts the transcript and the live events the objects
  give it by that config's `visibility`: a change shows within 10 s. The Worker's App has no router:
  `ChatMe.suggestedAgent` is the accounts actor's dry run of its App's `route.resolve`
  (`channel-web.routed`, one call per `/chat/api/me` when users may pick an assistant). The project
  routes run in the Worker over the stores' Worker halves (`projects`, `space.files`, `memory`, and
  `principals`, `document.convert` when given): a project route costs the store's calls, plus the
  directory's for its chats; a message in a project's chat the store's `get` (its project from the
  directory's entry).

On Cloudflare one script holds both Apps: channel-web adds about 1.3 MiB to it (265 KiB gzip; better-auth,
its core, zod, jose, OpenTelemetry's conventions), measured with wrangler 4.143.0 on a Worker of
runtime-pi, provider-anthropic, admin-api and the platform's components (3.3 MiB, 649 KiB gzip with
it).

```ts
import channelWeb, { worker as channelWebWorker } from "./src/pikit/channel-web/index.ts";
export const worker = defineApp({ components: [/* … */ channelWebWorker] });
export default defineApp({ components: [/* … */ channelWeb] });
```

## Artifacts (optional)

With `artifacts-sql`, `/chat/api/config` includes `artifacts: true`. Open the library or follow
`/chat/#/artifacts/<id>`: the link grants no access to the work or its source chat. Routes below are
relative to `/chat/api/artifacts` except guest redemption. Only redemption works without a session.
Writes require `x-pikit-chat: 1`.

- **Library:** `GET` lists work (`limit`, `offset`, and filters applied before paging: `q` title
  substring, `kind` `html|gallery|document`, `owner` `me|shared`, `sort` `updated|created|title`,
  `project` (a project id: only those shared with it that the caller may read, membership checked);
  items may carry `excerpt`, `count`, `thumbnail: true` and `assistant`, the creating agent); `GET /:id`
  opens it. When the caller cannot read it, or it does not exist (the same answer), `GET /:id` is `404`
  `{error: "not_found", message, canRequest: true}`.
  `GET /:id/thumbnail` serves the bundle-root image (png, jpeg or webp, `nosniff`, private 5-minute
  cache). `GET /:id/download` returns a ZIP of the current files to any reader (`?version=N` owner
  only), documents also `?format=html` or `?format=md` (owner and editors), as an attachment with
  `cache-control: no-store`; never a shareable link. `POST` creates a private document or design.
  Owners and editors read `GET /:id/source` and save with `POST /:id/source` (`title`, `kind`,
  `source`, `expected` current version). **Preview saved** shows the saved revision. On a conflict (`409`),
  save the local draft as a private copy or discard and reload; edits are not merged.
- **Review:** `GET /:id/comments` includes `canComment`. Viewers see the current revision's threads;
  commenters, editors and owners can `POST` a message or reply there. Authors and the owner can
  `DELETE /:id/comments/:comment`; only the owner can `POST /:id/comments/:comment/resolve` to
  resolve or reopen a thread.
- **Owner only:** `POST /:id/access` replaces grants with `emails` (verified accounts, `readerRoles`
  keyed by lowercase address), `project` with `projectRole`, or both. Roles default to `viewer`; send
  `{emails:[]}` to clear account and project access. The owner's `GET /:id` lists those readers as
  `emails` and `readerRoles` (what `access` takes) and as `people: [{id, email, name, role}]` (`id` the
  `web:` principal, `role` defaulting to `viewer`). `GET /:id/people/search?q=` finds whom to add:
  `{people: [{id, name, email}]}`, at most 8 verified, unbanned accounts whose name or email holds `q`
  (2 to 200 characters), never the caller or the owner; one accounts page per call, none for a
  non-owner (`403`). `GET /:id/history` lists versions and
  `GET /:id/history/:version` previews one (also for editors and commenters, read-only, without
  authors). For the owner each revision's `author` is `{id, name, mine}`: the principal, a name from
  the accounts (`Collaborator` for an unknown, banned or email-like one; `Operator` for
  `dashboard:`), and whether it is the caller's; each author is looked up once per page.
  `POST /:id/restore` with `{version, expected}` appends
  the older content as a new revision. `POST` or `DELETE /:id/publish` pins or revokes a public
  version. `DELETE /:id` removes the artifact.
- **Access requests:** `POST /:id/request-access` with `{message?}` (at most 500 characters, plain
  text) is always `202 {ok: true}` for a well-formed request: it never says whether the artifact
  exists, is already readable or was asked for. Only a stored request calls the optional
  `onAccessRequest({id, title, owner, requester, name, message?}, ctx)` of `provideArtifactRoutes` (to tell the
  owner; failures are logged). The owner's `GET /:id` has `pendingRequests` (a number);
  `GET /:id/requests` lists them as `{requests: [{id, principal, name, email?, message?, createdAt}]}`
  and `POST /:id/requests/:request` with `{approve, role?}` (`viewer`, `commenter` or `editor`, approval
  only) answers `{ok: true, decided: {id, principal, approved, role?}}` (`409` once decided).
- **Guests:** the owner lists, invites or revokes with `GET`, `POST` or `DELETE /:id/guests`.
  This is not an account invitation. At `/chat/#/guest/<invitation>` the recipient submits the
  emailed code to `POST /chat/api/artifact-guests/redeem` without credentials. No session is created;
  reloading the page loses the preview and the code cannot be reused. The page frames only the first
  configured preview host under `/a/v/`. See [email and gateway setup](../artifacts-sql/README.md).

### Operator routes

`/admin/api/artifacts*` (`artifact-admin-routes.ts`, served by the Worker on Cloudflare and the App
on a server) answer like the operator's other routes: `404` without `admin.auth`, `401` without an
operator; with a session cookie, a change needs `x-pikit-admin: 1` (the auth's rule; a bearer token
needs none). The operator always acts as `dashboard:<operator id>`, from the verified operator, never
from the request. The routes on one artifact are the chat's, with the same bodies and JSON:
`POST` (a document owned by `dashboard:<operator>`), `GET /:id`, `GET`/`POST /:id/source`,
`GET /:id/history`, `GET /:id/history/:version` (with a document's `source`),
`POST /:id/restore`, `POST /:id/access`, `POST`/`DELETE /:id/publish`, `GET`/`POST /:id/comments`,
`POST /:id/comments/:comment/resolve`, `POST /:id/comments/:comment/apply`,
`DELETE /:id/comments/:comment`, `GET /:id/people`, `GET /:id/people/search`, `GET /:id/download`,
`GET /:id/thumbnail`, `GET /:id/requests`, `POST /:id/requests/:request` (no `request-access` and no
`canRequest`: an operator reads everything). On any
artifact the operator sees and changes what its owner does (emails, roles, project, publication), but
`owner` stays actual ownership (`false` on someone else's): the detail says `operator: true`,
`ownerId` (the principal), `ownerName` and `ownerEmail` (from the accounts, banned users too) and the
project's `projectName` (from `projects`, when installed). A comment's author is the operator id
(`Operator` when it is an email address). There is no `DELETE /:id` (an operator never removes) and
no guest invitation (the owner's, in the chat).

`GET /admin/api/artifacts` is the inventory, never a user's library: `limit` (1 to 100, default 50),
`offset`, `q` (literal title substring), `owner` (a principal, `web:<id>` or `dashboard:<id>`),
`assistant`, `project` (an id), `kind` (`html|gallery|document`), `from` and `to` (last update, epoch
ms) and `visibility` (`private|shared|public`); a malformed one is `400`. It answers
`{items, nextOffset?, total, stats}`: each item `{id, title, kind, version, createdAt, updatedAt,
owner, assistant?, project?, shared, bytes, files, comments, publication?: {host, version, expiresAt?}}`
(here `owner` is the principal) with `ownerName`, `ownerEmail` and `projectName` when known;
`stats` is `{bytes, files, versions, published, shared, comments}` over every match. Names are looked
up once per page; an unreachable accounts or projects store leaves them out (logged), never fails the
page. `artifact-admin-routes.test.ts` covers the refusals (no `admin.auth`, no operator, a chat session,
a cookie without the header), an operator's edit, restore, sharing, publication and moderation of
another user's artifact, no removal, and the inventory's filters.

## The page

`/chat/` serves `chat-files.ts`, the module the page's build writes (`src/chat/`). The kit's copy is
empty: `/chat/` then says no page is built, and the API works alone. Every file is served under a
Content-Security-Policy: same origin only, images also `data:`, `blob:` and the avatar hosts of the
configured built-in providers (`google`: `*.googleusercontent.com`, `github`:
`avatars.githubusercontent.com`…; an OIDC platform's are not shown). An answer's markdown image of
another site is shown as a link, never loaded: an answer cannot carry what it read out in an image's
address. A failed sign-in's `?error=` shows its code's known text, else a generic one, never the
address's own words.

**Use https.** On plain http the cookies have no `__Secure-` prefix and no `Secure` flag, and anyone on
the network reads the session: http is for `localhost` only. Serve any other deployment over https
(`PIKIT_PUBLIC_URL=https://…`; behind a proxy that ends TLS, the App still makes `__Secure-` cookies
under an https `PIKIT_PUBLIC_URL`).

## How it is tested

- `conversations.directory` in every test is the contracts' in-memory double (`createMemoryDirectory`,
  which passes the directory's conformance suite), recorded from the test runtime's events as the
  provider's recorder records them (`directory.test-support.ts`); the project stores' doubles give a
  `conversation.audience` stage, projects-sql its own. The provider (conversations-directory) is tested
  by its own suite.
- `channel-web.test.ts`: every route on a server, over the runtime's doubles (`runtime.test-support.ts`)
  and a double of the accounts: config, sessions and the page's header, conversations, the list and
  its cursor, isolation (another user's chat id `404` on every route, the transcript and the search
  included), archive for everyone, hide for me and read marks (unread by others only), delete for
  everyone (its key reset, every route `404`), a new chat the directory has not recorded yet (the
  user's own key read, written and stopped; another's or one never made `404`; its first title given), history (a run's messages stored once with the message it answered, the runtime's user
  message never, a failed run's kept, pages), a lost run end (its state read, its answer delivered,
  replaced when heard late), a run that ends before its admission returns (a quick model: not busy, its
  message answered), an operator's follow-up and its run never shown, a scheduled prompt's run (read
  after the run before it, its answer once, heard or not), the live value in admin-api's
  shapes with its `entries` the transcript's (same id, same messages), a message held behind a
  run, the policy as a live setting on history and live events, the agents users may pick (allowed,
  refused, denied by routing, taken away; the one Routing suggests in `/me`, a dry run), the search, stop, duplicates, request ids, images and body
  limits (on Cloudflare under a call's 32 MiB), files (written before dispatch at
  `attachments/<request id>/`, the same paths again for the same request, names only in the
  transcript, a failed write `503` with nothing stored or dispatched, the bounds, named as not kept
  without a workspace; checked against a broken channel: no write, no names kept, a larger total on
  Cloudflare, each failed), refusals, the operator's routes, the live `signUp` setting, what setup declares, the
  lifecycle suite. Commands: listed in the config (the default,
  `"all"`, `[]`), run in the conversation with the user as sender, never dispatched nor in the
  transcript, once by request id, a failure's message, a routing denial running nothing and keeping no
  claim, a first message that is a command making the chat in its project's space, a command for some
  agents listed with the offered ones only and refused in another agent's chat.
- `projects.test.ts` and the repository's `projects-stores.test.ts`: the same cases
  (`projects.cases.test-support.ts`), over doubles of the stores (`projects.test-support.ts`) and over
  the real ones (projects-sql, tool-space-files' `space.files` with storage-blob-fs, memory-sql, their
  actors counted at the mailbox), `principals` and `document.convert` doubles in both: every project
  route, each first for who may not (`401`, `400` without the header, `404` for a
  non-member with every call of `space.files` and `memory` recorded as none and the logs byte for byte
  unchanged, `403` for a member's owner act), then what it does: projects (made, listed, archived apart,
  the overview's counts and recent changes, removal `409` then `204`), members (by email, a directory's
  person, unknown `404`, leave, the owner's removals and hand-over, principals linked), instructions
  (`409` behind `ifVersion`, versions, a credential refused unechoed), documents (text, an uploaded text
  file, a PDF through `document.convert`, `415` without one, a saved file's text with its source, the core
  budget's `400` saying what is left, a new mode keeping the text, parts, versions), files (upload by a
  person, idempotent by id, versions with their authors, download headers, trash and restore, `413`,
  a credential refused), memory (rules active with memory-recall's id, notes, replace, proposals from
  before the project), links, History (paged across the three logs: every entry once, each log in its
  order; restore through each store; the owner's acts `403` for a member; no route edits an entry) and
  its merge (pure), a chat in a project (its space, its agents, archived `403`, a non-member's `404`
  making nothing), posting (a removed member, an agent no longer allowed, an archived project: `403`,
  nothing dispatched; a chat of no project asks nothing), every member's chats and another's transcript
  (`?user=`; never written nor stopped by another: `403`), a project's chats for everyone and for me
  (its owner renames and archives a member's chat, never deletes it; a member does neither; hide is
  one's own; a removed member sees it no more),
  the notices (from this chat only, undone ones said, an undone undo), the migration (same ids and
  spaces, owners, the table dropped, idempotent, nothing without a store, a failure retried) and a
  removed user's projects. Each guarantee checked against a broken route (the `roleOf` check dropped,
  posting unchecked, a cursor per page instead of per log, the migration without `locate` or keeping its
  rows, notices unfiltered, a chat started without the project's space, posting ignoring the agents):
  each fails a test.
- `visibility.test.ts`: each policy value on messages, entries and the live value (a hidden block
  left out of the partial, a change only to what is hidden sending nothing), and what never shows under the defaults.
- Security cases: a spoofed `Host` gets no link nor email and `400` (accounts, the operator's routes),
  loopback hosts and `PIKIT_PUBLIC_URL` work; a client's `x-forwarded-for` never resets a rate limit,
  distinct addresses never share one; a squatter's password never works once the owner comes (magic
  link, confirmation); a user's `messagesPerMinute` (server and Worker); images by URL, never in a page,
  the owner only; a page's text bound; the accounts' calls refused on any key but the accounts
  actor's; `live.test.ts`: a view opened during an operator-only run, the user's message
  queued, streams nothing of it (the reviewer's probe), the user's next run streams; a run's messages
  announced with the transcript's ids, the runtime's user and system messages and own entries never.
- `conformance.test.ts`: the channel conformance suite (`answers: "pushed"`), the platform being the
  table (its writes failed or left hanging by the fixture).
- `remote.test.ts`: the Worker's half over a fake platform of one App per key (`scope: "one"`), each
  conversation's object and the accounts actor, one directory shared by every App: start (no index
  told), list and rename (the directory's, no object called), the transcript, a run's messages, delete
  for everyone (the key reset in its object), isolation (by id and by `?user=`, the object never
  called), live events cut in the Worker, entries told live from the object, the policy and the agents
  from the accounts actor's config, an agent picked reaching the object, `/me`'s suggested agent from
  the accounts actor's dry run, the search, image limits, an unreachable object, not busy after a run
  that ended before its admission returned, removal (the user's chats deleted, each key reset in its
  object). Projects with the project store in the Worker (a double in both Apps): the calls each route
  makes, a chat made in one reaching its object with the project's space, every member's chats and
  their counts from the directory, another's transcript from its object, the project's owner archiving
  a member's chat and never deleting it, `409` then `204`; a non-member's every route `404` with no
  object made and no file or memory read; the removed index calls answered by no one; the migration in
  the accounts actor, asked once by the Worker;
  commands listed by the accounts actor's config and run in the conversation's object, once by request id.
- `accounts-wiring.test.ts`: the real accounts (better-auth) through the routes, on a server and
  forwarded to the accounts actor on Cloudflare (the cookie cache first, its renewal sent back after a
  database read); chat and admin sessions never open each other's routes; every better-auth route the
  page uses reachable on both targets; an OIDC sign-in through the Worker (form_post, then the GET
  callback's `302` with its Location and both session cookies); a foreign `Origin` or `Referer` refused. `accounts/*.test.ts` test the accounts themselves.
- `command.test.ts`: `pikit channel-web` against a fake of the operator's routes (`Bun.serve`): the
  list page by page, invite (the link printed once, emailed or not), reset, ban and unban by id or
  email, remove asked first (`--yes` without a terminal), the App's origin, and each failure said
  (no token, a wrong one, no App, no routes, bad arguments).
- The view and the Settings section compile and bundle with the dashboard (`bun
  scripts/dashboard-build.ts` in the kit).
- The kit's workerd lane (`tests/workerd/test/channel-web.workerd.ts`): on real Durable Objects
  (deployment-cloudflare's class) through the Worker's `fetch`, composed as a project's (storage-do,
  storage-kv-sql, actors-do, runtime-pi with provider-faux, conversations-kv, router-basic,
  outbound-durable, admin-auth-token, admin-api): better-auth in the accounts actor (its bundle,
  AsyncLocalStorage, scrypt from `node:crypto`, Web Crypto), sign-up and sign-in with a password, the
  cookies (`__Secure-` and `Secure` on https only, path `/chat/`), a message and its answer (the
  transcript), the live view (the value whole, then ops; `entries` whose ids the transcript has), another
  user's every route on a chat `404`, an operator's follow-up never in the user's transcript or live
  view, the search, an agent picked (and suggested by `/me`), the accounts' tables in the accounts actor only;
  an invitation's link setting a password, a ban refused once the cookie cache expired (the actor asked
  then, its answer renewing the cache cookie; a foreign `Origin` refused through the forwarder);
  `email.send` in the default App only: the config says so, a magic link signs a new user in, a
  password sign-up verifies first, an invitation is emailed; one title in the chat and the dashboard
  (the directory's), a rename the dashboard's too. Projects: a chat made in one is in the project's space as conversations-kv records it (a
  `/rules` fixture says the space it runs in), the same for each chat of it, the user's personal space without; a command
  typed runs in its object once; a non-member's every route `404` until added, then every member's
  chats read and posting refused once removed; `409` while it has chats; the former projects carried
  over by the accounts actor with their spaces (a double of the project store in both Apps:
  projects-sql's halves are built apart).

Not covered yet: the page, the view and the Settings section in an automated browser test (the page's
projects and command notes are checked by its build and `scripts/chat.test.ts`; the project page was
tried by hand in a browser over the doubles); the Worker's half over the real stores' Worker halves
(`remote.test.ts` uses doubles; the repository's workerd e2e, `tests/workerd/test/projects-e2e.workerd.ts`,
runs the routes in a Worker with the real components). The whole flow with the real components and an
agent is the repository's `tests/acceptance/projects.test.ts`.

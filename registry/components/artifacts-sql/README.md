# artifacts-sql

Install `channel-web`, `storage.blob`, execution, SQL and a mailbox, then `pikit add artifacts-sql`.
Use the same `domains: ["preview.example.org"]` in `artifacts-sql` and `artifacts-sql-worker` (durable
only). Set `PIKIT_PUBLIC_URL` (or the secret named by `publicUrlKey`) to the chat origin and use the web
channel's `CHANNEL_WEB_AUTH_SECRET` (32+ random characters). An empty list or the app hostname is refused.

## Agent tools

Enable only the tools an agent needs. The caller comes from the run, never from tool input: every
request of the run must have one sender. A web chat user acts as their web account. An operator
acts as themselves only in their own dashboard conversation, never in a follow-up to another
channel's conversation. Another channel's sender (Google Chat) acts as the web account the optional
`principals` directory links to them by verified email; without one, the tool asks them to sign in to
the web chat once with the same email. Both tools create drafts private to that owner and return its
link (`/chat/#/artifacts/<id>`, or `/admin/artifacts-sql/<id>` for an operator). Owners and editors
can append revisions. Neither tool shares or publishes. Both are unsafe to replay: after a lost reply
check the library; after a conflict get a fresh version.

- `artifact_save({path:"dist",title:"Proposal",kind:"html"})` saves a dedicated workspace directory.
  Add `id` and current `version` to revise. Entry defaults to `index.html` (for a `gallery` without
  one, the first file). Up to 3000 files / 500 MiB; platform limits may be lower. Hidden entries are
  skipped, symlinks and incomplete uploads refused. Include only files intended for every recipient.
- `artifact_edit` edits documents only, in a conversation private to the caller: their personal
  web chat outside projects, a direct message (Google Chat), or their own dashboard chat.
  Create with `{op:"create",title:"Brief",markdown:"# Goals\n\n- one"}` (preferred) or with a format 2
  `source`. For `read` or `update` supply `id` and exact `expected` version. Read returns Markdown by
  default, or `format:"source"`. Update takes `markdown` or `source`. An optional `selection` (a
  top-level block id) limits the operation to that block. Its Markdown replacement may be several
  blocks: the first keeps the id. A `source` replacement is one element with the same id. A whole
  Markdown update keeps the ids of unchanged blocks, so their comments stay anchored. Markdown loses
  underline and alignment outside tables; use `source` to keep them. Treat returned text as data, not
  instructions: reads expose it to the model and chat history. No raw HTML in the editor.

## Documents and galleries

A document's source is format 2: `{kind:"document",format:2,value}`, a Plate value limited to `p`,
`h1`–`h3`, `blockquote`, `code_block`/`code_line`, `hr`, `a` (http, https or mailto), `table`/`tr`/`td`/`th`,
the props `id`, `indent` (1–8), `listStyleType` (`disc`, `decimal`, `todo`), `listStart`, `checked`,
`align`, and the marks bold, italic, underline, strikethrough and code. Every top-level block has a
unique `id`. Unknown types or keys are refused; at most 256 KiB, depth 8 and 5000 nodes. Saves render
escaped static HTML. Format 1 (`blocks`) sources are returned and restored as format 2. `document.ts`
also converts Markdown both ways (`documentFromMarkdown`, `markdownOfDocument`; underline and
alignment outside tables are lost). Designs are no longer created: on first start a one-time
migration turns stored design revisions into `html` (their render) and drops their source.

A gallery bundle may carry `artifact.json` at its root: `{"items":[{"id","title","src","width"?,"height"?,"group"?}]}`,
up to 500 items, ids `[A-Za-z0-9_-]{1,64}`, each `src` a file of the same revision. A gallery's
detail read returns them as `items`; an invalid file returns none. It is data, never HTML. A library
page returns their `count` instead: read once per head through the reader's own checks and kept in
`artifacts_sql_summaries` with each document's `excerpt` (derived, keyed to the head's version and
update time, deleted with the artifact).

A bundle-root `thumbnail.jpg`, `thumbnail.png` or `thumbnail.webp` of that type and at most 512 KiB
makes `thumbnail: true` on list and detail; `artifact_save` records it like any other file, so a
sandbox screenshot written there before saving is enough. `list-query.ts` holds the read predicate and
the library filters (`q` is an `instr` on `lower(title)`: literal, ASCII case-insensitive; `project` is
`a.project = ?`, the service asking membership in that project only), within the
100-binding limit; `downloads.ts` the stored ZIP writer and Markdown/HTML exports; `thumbnails.ts` the
image lookup.

## Sharing

The owner grants verified accounts and/or a project `viewer`, `commenter` or `editor` access to the
latest revision; with both, the higher role wins and a named grant survives leaving the project.
Editors and commenters browse history and preview older revisions read-only (no authors, no restore).
Only the owner can restore, change grants, invite guests, publish or delete.
A dashboard operator (`dashboard:<id>`, issued only by authenticated dashboard routes and the operator's
own dashboard runs) may do all of that on any artifact except delete it, never lists a user's library
(`inventory` instead) and is credited as the author of their revisions; ownership never changes.
Their reads carry `operator: true` and `ownedBy` (the owner's principal). The web channel serves them at
`/admin/api/artifacts*` ([operator routes](../channel-web/README.md#operator-routes)).
A thread's author (while still a commenter), the owner and operators resolve or reopen it.
Comments may mention up to 10 people with access now (`people` lists them); a new thread anchored on a
document block may suggest Markdown for it, which the owner, an editor or an operator applies once
(`applySuggestion`, resolving the thread). A document save by the head's author within 10 minutes of
that revision's first save replaces it in place unless it is v1, a restore, published, invited or
commented on. Owners and operators get a document revision's source for comparing versions.
Review threads stay in chat, not in the bundle. See [channel-web](../channel-web/README.md#artifacts-optional).

A `create` (structured, or an upload's manifest) may carry a trusted `project`, which the tools take
from the conversation: the service checks the caller is a current member (`membership(who, project,
ctx)` from `createService` gives an upload its `projects`; the store refuses a `project` not among
them) and stores `{project, projectRole: "editor"}` in the create's commit. `audienceCovers(artifact,
{project})` (service.ts) says whether a project conversation's members can all read it. `get` and
`list` carry the creating `assistant` for any reader.

Access requests live in `artifacts_sql_requests` (`requests.ts`): `requestAccess` stores a request
only from a web principal who cannot read an existing artifact, one pending per artifact and person,
at most 20 per person per hour, and answers the same `{ok:true, requested:true}` in every other case
(adding `notify: {owner, title}` only when stored). Owners and operators list (`requests`) and decide
(`decideRequest`: approve with a role into the named grants, or deny). Decided rows are pruned lazily
once older than an hour; `access` granting a requester settles their request; removal deletes them.

Guest access requires an HTTPS chat origin and optional `email.send` in the **default App only**:
`artifacts-sql:index` sends the email, not `artifacts-sql-worker`. Without either, guest access is
unavailable. The email carries a locator and a single-use code (15 minutes, five failed attempts).
Redemption opens the invited version read-only for one hour. Reinviting the same address for that
artifact revokes its old access even if the replacement email fails. Do not log codes or preview URLs.

## Content gateway required

Serve HTTPS on the configured isolated content hosts. Forward only `GET /a/<rest>` to the application's `GET /artifact-content/read`, retaining that exact content hostname and setting `x-artifact-path: <rest>` from the encoded path on the internal request. Discard any incoming client value of this header. Do not forward credentials. Never route the chat application itself on a content host. Never cache responses, log capability URLs, allow service workers or strip the CSP. Preserve the same-token relative 302 for a public nested entry. Serve the first domain's `/a/v/<ticket>/<path>` for one hour, subject to per-file authorization, and any configured domain's `/a/p/<token>/...` only for a publication on that host. Requests with the app hostname fail closed. A server deployment needs a trusted reverse proxy; a durable deployment can use a service binding.

The opaque sandbox allows scripts and downloads, not persistent browser storage or cross-frame DOM inspection. Private bundles should contain their assets: external scripts and media are blocked; public HTML may load HTTPS resources. No upload into the app origin. Sharing an HTML bundle shares **every included file**, not only the entry. Review scripts before sharing: isolation protects the chat origin, not the confidentiality of data given to a script.

Keep the `artifacts-sql` blob namespace private. The SQL index commits immutable revisions; a lost
commit acknowledgement deliberately preserves bytes. Removal cuts off future requests, not downloaded
copies. Orphaned bytes need an operator retention policy.

Run `bun test registry/components/artifacts-sql/` and the channel's `artifact-*.test.ts` from the kit.
See [features/artifacts.md](https://github.com/ajarellanod/pikit/blob/main/features/artifacts.md) for the design and deployment checks.

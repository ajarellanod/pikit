# Artifacts

A web user can keep and revise work independently of the chat that produced it. The optional
[`artifacts` contract](../docs/contracts.md#artifacts-artifactsts) is experimental. It changes neither
Pi's loop nor file attachments. A chat link identifies an artifact; it grants nothing in either direction.

## Who can do what

New work is private. The owner can grant up to 64 verified accounts individual roles **and** give one
project a role (either, both or neither). Someone with both grants gets the higher role; leaving the
project keeps a named grant. The project's current membership, not a cached listing, decides access. Conversation
participants get no automatic grant, except that a tool saving from a project conversation may create
the work shared with that project as editor (the project comes from the conversation, never from the
model or a page, and the caller must be a current member). Signed-in collaborators follow the latest
saved revision. Readers see which assistant created it.

**Requesting access** (as in Google Docs): a signed-in person who opens a link they cannot read gets
`404` with `canRequest: true` (the same for an unknown id) and may ask the owner, with an optional
message of up to 500 characters. The answer never reveals whether the artifact exists, is already
readable or was asked for: only real requests are stored, one pending per artifact and person, at
most 20 per person per hour (the rest are dropped silently). Only then may the channel tell the
owner. The owner or an operator sees `pendingRequests`, lists them and approves with a role (a named
grant added or updated; the project and other grants unchanged) or denies.

| Role | Access |
| --- | --- |
| Viewer (default) | Open the current render and read its review threads. |
| Commenter | Also start threads and reply to open ones, and browse earlier revisions read-only (no authors). |
| Editor | Also read the current structured source and append revisions, including via an enabled agent tool. |
| Owner | Also see all threads and revision authors, download older revisions, restore, moderate, change access, invite guests, publish and delete. |
| Dashboard operator | Everything the owner can on any artifact except delete; browses all of them in the inventory, never through a user's library. Their revisions are credited to them; ownership stays. |

Operators work at `/admin/api/artifacts*` (channel-web, behind `admin.auth`), always as
`dashboard:<operator id>`: the chat's routes on one artifact with the same JSON (the view says
`operator: true` and who owns it, never that the operator does), and an inventory with filters
(owner, assistant, project, kind, dates, visibility) and totals in place of a library. There is no
operator removal route. Revision authors reach owners and operators as names from the accounts
(`{id, name, mine}`, never an email address; `Operator` for the dashboard). The share dialog gets
the readers' names and roles (`people`) and searches verified accounts by name or email to add
(owners and operators only, at most 8). See [operator routes](../registry/components/channel-web/README.md#operator-routes).

Threads stay on their revision. A gallery item or document block ID, or a point on an HTML page
(`{kind:"page",target:"page",x,y,w?,sy?}`: fractions of the frame, its width in px and the page's
scroll fraction), is an optional anchor, not a command to the preview. Older design-layer anchors stay
readable; new ones are refused. A reply inherits that anchor. Authors can delete their own visible
messages without deleting replies. The thread's author (while a commenter), the owner and operators
can resolve or reopen it. A comment may mention up to 10 people who have access now (the owner, named
readers, current project members; never guests or public visitors); the others are dropped, and the
chat answers with who was kept so it can notify them. A new thread on a document block may suggest
Markdown for that block; the owner, an editor or an operator applies it once as one save, which
resolves the thread and records the version. Limit: 200 messages
across the artifact, 2000 characters each. Guest and public previews never include review threads.

## Saving and restoring

- `artifact_save` saves a dedicated workspace directory as `html` or `gallery`. The preview contains
  **all** included files. It is not an editable document inferred from arbitrary HTML.
- A gallery may include `artifact.json` listing its pieces (`items`: id, title, file, optional size and
  group); the detail view returns them for review pins and a piece strip.
- Create a `document` in the library or use `artifact_edit` in a personal web chat. Its source is a
  format 2 Plate value from a fixed allowlist (paragraphs, three heading levels, indent lists and task
  lists, quotes, code blocks, rules, links, tables, five marks), at most 256 KiB, depth 8 and 5000
  nodes. Older block documents open as format 2; stored canvas designs became `html` revisions.
  The tool can read or replace one block by ID. The provider renders escaped text and stores
  editable source separately, never as a downloadable file in the render.
- `artifacts-sql:index` commits a complete revision in SQL after staging immutable bytes in `storage.blob`.
  A stale version conflicts; there is no real-time merge. Autosaves coalesce: a document save by the
  head's author within 10 minutes of that revision's first save replaces it (same version number, new
  render; the old bytes stay orphaned) unless it is version 1, a restore, the published or invited
  version, or has comments. Someone holding that version number gets no conflict for the replaced
  content; compare `updatedAt`. Restoring an older version appends a new one
  visible to today's audience. It does not restore old permissions, move comments or republish.

## Library and downloads

- The library list filters before paging: a literal title search, kind, mine or shared with me, and
  sort by updated, created or title. Documents carry a short text `excerpt`, galleries the item
  `count` of a valid `artifact.json` (read once per head, then cached in SQL).
- A bundle may include `thumbnail.png`, `thumbnail.jpg` or `thumbnail.webp` at its root (at most
  512 KiB). The list and detail then say `thumbnail: true` and the chat serves it to readers on their
  session. Documents have none.
- Any reader downloads the current revision as a ZIP of its files (stored, uncompressed, streamed);
  documents also as HTML (the render) or Markdown (owner, operator and editors, from the source). Only
  owners and operators download older revisions. Downloads are session-only, never links.

## Sharing outside chat

**Guest:** the owner invites an email address to the current revision. HTTPS and `email.send` in the
provider's default App are required. The email contains both a locator and a one-time code: anyone with
that email can redeem it within 15 minutes. This opens a revocable one-hour preview, not an account.

**Public:** the owner pins a revision on an allowed host, optionally with an expiry. Only one public
link is active per artifact. Updating it on the same host keeps the active URL; changing hosts replaces
it. Account grants, guest access and publication are independent. Revoke each separately.

Preview URLs are bearer credentials. Never log them. Every file request rechecks access, but revocation
cannot recall downloaded bytes. Test a gallery and nested site through the actual isolated gateway:
check host rejection, expiry, project removal, guest revocation and that editing leaves pinned versions
unchanged. See [gateway setup and security limits](../registry/components/artifacts-sql/README.md) and
[chat routes](../registry/components/channel-web/README.md#artifacts-optional).

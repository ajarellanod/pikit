# Artifacts

A web user can keep and revise work independently of the chat that produced it. The optional
[`artifacts` contract](../docs/contracts.md#artifacts-artifactsts) is experimental. It changes neither
Pi's loop nor file attachments. A chat link identifies an artifact; it grants nothing in either direction.

## Who can do what

New work is private. The owner can grant up to 64 verified accounts individual roles **or** give one
project a role. The project's current membership, not a cached listing, decides access. Conversation
participants get no automatic grant. Signed-in collaborators follow the latest saved revision.

| Role | Access |
| --- | --- |
| Viewer (default) | Open the current render and read its review threads. |
| Commenter | Also start threads and reply to open ones. |
| Editor | Also read the current structured source and append revisions, including via an enabled agent tool. |
| Owner | Also see all revisions and threads, restore, moderate, change access, invite guests, publish and delete. |

Threads stay on their revision. A gallery item, design layer or document block ID is an optional text
anchor, not a command to the preview. A reply inherits that anchor. Authors can delete their own visible
messages without deleting replies. Only the owner can resolve or reopen a thread. Limit: 200 messages
across the artifact, 2000 characters each. Guest and public previews never include review threads.

## Saving and restoring

- `artifact_save` saves a dedicated workspace directory as `html` or `gallery`. The preview contains
  **all** included files. It is not an editable document inferred from arbitrary HTML.
- Create a `document` or `design` in the library or use `artifact_edit` in a personal web chat.
  Documents have up to 500 heading, paragraph, bullet or numbered blocks. Designs have up to 200 text,
  rectangle or ellipse layers on a 64–4096 px canvas per axis. Both accept at most 256 KiB of validated
  JSON. The tool can read or replace one item by ID. The provider renders escaped text and stores
  editable source separately, never as a downloadable file in the render.
- `artifacts-sql:index` commits a complete revision in SQL after staging immutable bytes in `storage.blob`.
  A stale version conflicts; there is no real-time merge. Restoring an older version appends a new one
  visible to today's audience. It does not restore old permissions, move comments or republish.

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

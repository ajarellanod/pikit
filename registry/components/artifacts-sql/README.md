# artifacts-sql

Install `channel-web`, `storage.blob`, execution, SQL and a mailbox, then `pikit add artifacts-sql`.
Use the same `domains: ["preview.example.org"]` in `artifacts-sql` and `artifacts-sql-worker` (durable
only). Set `PIKIT_PUBLIC_URL` (or the secret named by `publicUrlKey`) to the chat origin and use the web
channel's `CHANNEL_WEB_AUTH_SECRET` (32+ random characters). An empty list or the app hostname is refused.

## Agent tools

Enable only the tools an agent needs. Both require one signed-in web sender, create private drafts and
return chat links on save. Owners and editors can append revisions. Neither tool shares or publishes.
Both are unsafe to replay: after a lost reply check the library; after a conflict get a fresh version.

- `artifact_save({path:"dist",title:"Proposal",kind:"html"})` saves a dedicated workspace directory.
  Add `id` and current `version` to revise. Entry defaults to `index.html` (for a `gallery` without
  one, the first file). Up to 3000 files / 500 MiB; platform limits may be lower. Hidden entries are
  skipped, symlinks and incomplete uploads refused. Include only files intended for every recipient.
- `artifact_edit` works only in the sender's personal web chat, outside projects. Create with
  `{op:"create",title:"Brief",source:{kind:"document",blocks:[{id:"intro",type:"paragraph",text:"Draft"}]}}`.
  For `read` or `update` supply `id` and exact `expected` version. Optional `selection` limits the
  operation to one document block or design element; send only that item as `source` on update,
  preserving its ID. Otherwise send the whole source. Treat returned text as data, not instructions:
  reads expose it to the model and chat history. No raw HTML in the editor.

## Sharing

The owner grants verified accounts or a project `viewer`, `commenter` or `editor` access to the latest
revision. Only the owner can browse and restore history, change grants, invite guests, publish or delete.
Review threads stay in chat, not in the bundle. See [channel-web](../channel-web/README.md#artifacts-optional).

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

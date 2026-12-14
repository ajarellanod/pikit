# Maintenance lessons

- A registry component README ships outside the kit. For a design note, `scripts/registry.test.ts` requires both the exact `features/<note>.md` path as the link text and the matching absolute GitHub `blob/main/` URL, not a relative path or a friendly title.

- Bun 1.4.2 on macOS identifies stdin redirected from `/dev/tty` as a terminal but never reads its keystrokes. In `curl | sh` installers, reopen the actual terminal device for Bun. Obtain it with `tty` on a saved stdout descriptor: inside command substitution, stdout is already a pipe, so `$(tty <&1)` does not find the terminal. Test the installer through a pipe in a real PTY, not only the CLI directly.
- Preset loading lives in `packages/cli/src/project/registry-source.ts`; validation is in `packages/cli/src/registry/commands.ts`. There is no `registry/presets.ts` or `src/registry-source.ts`: locate files before reading them.
- When the user asks for no agents, finish the work in the main session; do not launch or resume subagents. Stop any outstanding delegated edits before taking over their files.
- Preset integration tests that repeatedly validate the full registry (all channel/feature combinations and dashboard providers) need an explicit timeout, not Bun's 5-second unit-test default.
- With the dashboard installed, model requests include background conversation titles. E2e tests must distinguish those completions from agent runs, and wait for durable delivery receipts before restarting a Worker.

- Locate guessed documentation/source filenames before reading them: `packages/contracts` and `packages/pi-adapter` have no package-local README; the dashboard's HTTP client is `registry/dashboard/files/src/lib/api.ts`, not `lib/admin.ts`. Generated projects use `src/dashboard/src/lib/api.ts`; list their views instead of assuming `conversations/home.tsx` exists.
- Locate files even when source comments name them: `packages/pi-adapter/src/skills.ts` does not exist (the runtime loader is in `agent.ts`), and the `features/skills-catalog.md` link in `contracts/src/skill.ts` is stale. Use `find` or `rg --files` before reading.
- A listener on TCP 9222 does not prove a CDP endpoint is available: check `/json/version` before attaching agent-browser. Chrome's remote-debugging mode may need browser-use's connection flow instead.
- `wrangler deployments list --json` lists deployments oldest first in the current CLI: select the greatest `created_on`, not element zero, to record the active or rollback version; verify the active version against `/health`.

- The boundary import scanner treats strings and regexes in tests that contain `import ... from` as actual imports, even inside fixture readers. Avoid putting that phrase in test helper source; use file/path fragments instead.

- External-registry fixtures must satisfy the complete `ManifestSchema`, including the required `optional.capabilities` and adapter range when depended on, before exercising another validation failure.
- Failed-install rollback tests must explicitly assert the unfinished-operation marker, then compare the other restored files; the marker intentionally survives because `node_modules` is not restored.
- Validation worktree dependency links must remap workspace source directories only, never local `node_modules` directories (otherwise `.bin/vitest` can link to itself).
- For files shared with a background agent, reread the exact current block before editing. Every replacement must be unique; merge overlapping edits and omit speculative/nonexistent matches.
- Reading pi-durable's SQLite from a test: since Pi 1.8.0 (schema v3), indexed strings such as `runtime_pi_submissions.request_id` and `runtime_pi_documents.kind` hold plain text (`'m1'`, not `'"m1"'`). And `createConversation` with `conversations: "root"` returns the root only the first time; a test channel must keep the id it got, or each message lands in a new conversation.
- A retry test with a 20 ms delay raced the SQLite commit twice on a busy host: inject `runtime.now` and advance it past the time reported by `onIdleUntil` only after `whenIdle` returns.
- In `provider-failover.workerd.ts` the first turn loads two lazy SDKs through Vitest. A 10 s poll timed out on both Pi 1.6 and 1.10 on alex-devbox (12.7 s in isolation with a longer poll); allow for that cold start, not for extra requests.
- workerd lane: `evictDurableObject` hangs while an alarm event is still driving a run, and `abortAllDurableObjects()` during an in-flight event crashes the Vitest pool. To evict mid-run, fake `Date` a day ahead (alarms then do not fire on their own), fire each alarm with `runDurableObjectAlarm`, and evict between two alarms.
- The docs and comments write `"typing…"` with U+2026 inside the quotes: an edit's oldText that crosses such a line must copy it exactly (it never ends at `"typing`); for a long header with one, replace by indices in `js_exec` instead.
- In an edit's oldText/newText, write non-ASCII characters literally (`§`, `⭐`, `…`), never as `\u00a7`-style escapes: an escape matches nothing (or lands literally in the file), and a garbled oldText can still match a nearby span loosely and replace it. After any surprising "replaced", reread the block.
- In edit-tool text, write non-ASCII characters (`…`, `→`) literally, never as a doubly escaped `\\u2026`: that lands in the file as the six characters `\u2026`. After editing docs, `rg 'u20[0-9a-f]{2}'` the files.
- Twice in one session the edit tool still wrote `\u00a7` as six characters despite the lessons above. For text with `§` or `…`, write the edit from `js_exec` (`String.fromCharCode(0xa7)`, a unique-match check before replacing), then `rg 'u00a7|u20[0-9a-f]{2}'` the files.
- Other agents may work in this same checkout. Touch only files you created or were asked to change, and commit by explicit paths (`git add <your paths>`), never `git add -A` or `git commit -a`: once that swept another agent's draft into a commit.
- Taking over a worktree with changes already staged (a previous agent's `git rm`): a plain `git commit` after `git add <paths>` commits everything staged, and once swept a staged deletion into an unrelated commit. Run `git diff --cached --stat` before every commit, or commit with `git commit <paths>`.
- Working in a separate worktree (`../pikit-<branch>`): give the edit, write and read tools absolute paths into it. A relative path resolves against the session's cwd, the main checkout, where another agent may be working (it once wrote there).
- wrangler behaves differently when it detects an AI agent running it (`detectAgent()`): with no `name` in the config it names the Worker after the project only for an agent, and fails for a person or on CI. Pass `--name` (as `pikit up` does), and reproduce a CI failure with a clean environment: `env -i PATH="$PATH" HOME="$HOME" CI=true <command>`.
- pikit 0.0.x promises no compatibility: never add backward compatibility (aliases, old-format readers, migrations from earlier schemas, "start fresh" handling for old data). Rename and change freely; only provider names (Cloudflare, Docker…) stay as they are, because that is where it deploys.

- The user's Cloudflare test bot is `/Users/alex/Projects/Personal/pikit-telegram-cloudflare`, deployed as the Worker `pikit-telegram-bot` (the name in its `wrangler.jsonc`; it holds the secrets). To ship this checkout's changes there: `bun scripts/template.ts telegram-cloudflare ../pikit-telegram-cloudflare` (regenerates it, packing `vendor/*.tgz` from `packages/`: copying files is not enough for package changes), then `npm ci` and `npm run deploy` there (waits for `/health`, rolls back a version that does not start, sets the webhook). Never `wrangler deploy --name <another name>`: a new name creates an empty Worker with no secrets (`pikit-telegram-bot-dash` was one, deleted). Before deploying, `npx wrangler secret list --name <name>` shows whether it is the real one.
- When other agents have uncommitted changes in this checkout, regenerate the bot from a clean worktree of the commit to ship (`git worktree add ../pikit-deploy-<sha> <sha>`, `bun install`), not from the working tree: the template copies the registry as it is on disk.
- To repair a stray six-character `\u00a7` from `js_exec`, never write it as a string literal there: a `'\\u00a7'` in the code arrives unescaped (it is `§`) and matches nothing. Build it: `String.fromCharCode(92) + "u00a7"`, check the match count, replace, then `grep -c u00a7` the files.

- It happened four more times in the contracts audit, in edit and write text alike (`\u00a7`, `\u2026`): never type a `\u` escape in any tool's text, not even in JSON. Type the character itself (`§`, `…`), or keep the text ASCII ("...", "SPEC 3.3"), and `rg 'u00a7|u20[0-9a-f]{2}'` every file touched before committing.

- On `alex-devbox` (GCP VM, no `/dev/kvm`) QEMU runs under TCG: execution-gondolin's `gondolin.test.ts` fails 3 cases identically on main (argv exit codes, "a command runs in cwd", timeout kill). That is the host, not a regression: compare with a worktree of main before chasing them.
- The whole `bun test` (about 4,500 tests, 6 to 7 minutes) is not a quick check: turn on `caffeinate` first and bound it (`perl -e 'alarm 2300; exec @ARGV' bun test`). Once a run stalled for over 40 minutes and failed unrelated tests by timeout (982 s on a 5 s test): rerun those files alone before suspecting the code.
- Bun 1.4.2 quirks met in channel-web's security fixes: `new Request(request, { headers })` keeps the request's own headers when the new `Headers` is empty (a dropped header survives): build from `request.url` with method, headers, body (`duplex: "half"`) and signal (`withClientAddress`). And `expect(obj).toMatchObject({ field: expect.stringMatching(...) })` overwrites `obj.field` with the matcher: match a copy (`{ ...obj }`) when the object is used afterwards.

- Cloudflare Containers (wrangler 4.143): named `images` need `scheduling_policy: "durable_object"`, and such a container refuses `max_instances` and `instance_type` (the size is `ctx.container.start({ instance })`). Check a containers config with `wrangler deploy --dry-run` (it builds the images with Docker) before documenting it. In a container, overlayfs cannot rename a directory of the image itself (EXDEV): move entries into it instead.

- Never use `git stash` in a worktree to compare against a clean tree: the stash list is shared by every worktree of the repository, and a `git stash` with nothing to stash followed by `git stash pop` pops another agent's stash (it happened once; it was put back with `git stash store`). Compare with `git worktree add` of the commit, or `git show <rev>:<path>`.

- `bun run registry generate` writes `registry/registry.json` but not the shadcn items in `registry/ui/r/`: after a merge or a component's `description` change also run `bun scripts/ui-registry.ts generate` (`scripts/dashboard.test.ts` checks it). `docs/contracts.md`'s overview table is pinned to every manifest's capabilities by `packages/cli/src/registry/capabilities.test.ts`: a new component's requires change its rows.

# Contract rules

When adding or changing a contract in `@pikit/contracts`, a Pi-typed contract in `@pikit/pi-adapter`,
or a registry's own contract:

1. Real usage first. Add a contract, method or field only with the component that produces or
   consumes it. No speculative generality.
2. Right layer. Shared vocabulary in `@pikit/contracts`; Pi's shapes in the adapter; a feature's own
   contract with its defining component; nothing domain-specific in `@pikit/core`. Platform handles
   (`WORKERS_HOST`) live behind their own subpath.
3. Depend on the narrowest contract that states the intent. Never reach for a lower-level capability
   or duplicate config that a contract already carries (execution-do pushes to `proposals.remote()`,
   with its `branchPrefix`, never to `repo.github` with a prefix of its own).
4. Guarantees, not policy. Contracts state observable guarantees; components choose policy. Shared
   helpers implement protocol, with policy passed in.
5. Every stated invariant is enforced in one shared place (the helper, the provider entrypoint) and
   covered by a test. A rule only written in a comment is a bug (the `dashboard:` request ids were
   "never" used by channels until `admitInbound` refused them).
6. Trace the whole flow. Every supported field survives normalization, dispatch, persistence and
   delivery, or the contract says it does not.
7. Prove it. A runner-independent conformance suite checks the public behaviour, with negative cases
   for authorization, approval gates, data loss and duplicates. Fixtures never bypass a guarantee for
   every case (an `override` on every approval hid `checks_failing`). Check a new case catches a
   broken provider (mutate it, see the case fail, restore). Run it on a real provider of each
   supported target (workerd for `durable`).
8. Stability needs two independent providers passing the suite (or SPEC's decision for
   project-provided contracts). One provider on two targets is not two.
   The runtime's contracts are the exception: Pi is their only provider, for good (SPEC §3.3).
   Never plan, propose or design for a second agent runtime.
9. Update exports, the capability catalogue (`packages/cli/src/registry/capabilities.ts`),
   `docs/contracts.md`, SPEC and every affected README in the same change, then `bun run registry
   generate` and `validate`; report what the tests do not cover.
10. Agent tool names are lowercase snake_case (`^[a-z][a-z0-9]*(_[a-z0-9]+)*$`): a family shares its
    prefix (`delegate_tasks`, `schedule_list`), a lone tool reads verb_noun (`ask_user`). Never
    camelCase (`askUser` and `listSchedules` had to be renamed). `registry validate` refuses any
    other (tool-mcp's server-given names are exempt).
11. A component's settings are its own. Its dashboard code (`view/`, `settings/`) calls only
    `useSettings("<its name>")`, never another's and never the `/settings` routes; its shipped files
    `declare` and `get` only its own. What it needs of another is that one's to show: a part of a
    shared Settings entry (`defineSettings`' `entry`, as Agents = runtime-pi + agents-live and Routing
    = router-rules + router-basic), or that component's own section. `registry validate` refuses the
    rest (`checkSettingsOwnership`); router-basic once edited runtime-pi's overrides, and router-rules
    read router-basic's and channel-web's settings.

# Downloaded references

- `/Users/alex/Projects/Personal/pi` — Pi monorepo (`earendil-works/pi`); read the pinned tag (`git show v1.10.0:packages/durable/...`; `packages/durable`, `packages/chord`, `packages/codemode`, `packages/schema` (pi-schema, new in 1.5.0: Pi's JSON Schema checks and builders, in place of TypeBox), `packages/telemetry` (pi-telemetry: the `TelemetrySpan` that `@pikit/core`'s `Context.telemetry` copies)) after `git fetch --tags`, the local `main` checkout is stale. Each package's `CHANGELOG.md` says what a bump changes.
- `/Users/alex/Projects/Personal/beautiful-ui` — Beautiful UI (`slev12397/beautiful-ui`, MIT): the primitives and the harness the dashboard's look is ported from (`components/primitives`, `components/atoms`, `components/site/IceCreamHarness.tsx`, `app/globals.css`); live at https://www.beautifului.dev/harness. Its `SidebarNav` icons (`@central-icons-react`) are paid: never install them.
- `/Users/alex/Projects/Personal/comark` — Comark (`comarkdown/comark`, MIT), the dashboard's markdown engine (`comark`, `@comark/react`, pinned 0.7.0): `docs/content/3.rendering/5.react.md`, `packages/comark-react/src/components`. `<Markdown>` is an async (server) component: in the dashboard parse with `parseMarkdown` and render `MarkdownDocument`.
- `/Users/alex/Projects/Personal/shadcn-ui` — shadcn CLI and registry (sparse: `packages/shadcn`, `packages/registry`, `apps/v4/content/docs/registry`), checked at 4.21.1.
- `/Users/alex/Projects/Personal/better-auth` — Better Auth (`better-auth/better-auth`, MIT), shallow clone checked out at tag v1.7.7 (detached; `main` differs): `packages/better-auth/src` (`auth/minimal.ts`, `cookies`, `api/routes`, `plugins/admin`, `plugins/generic-oauth`), `packages/core/src` (`db/adapter` = `createAdapterFactory`, `db/get-tables.ts` schema, `social-providers`, `types/init-options.ts`), `docs/content/docs/guides/create-a-db-adapter.mdx`. Researched for channel-web's end-user auth.
- `/Users/alex/Projects/Personal/rivet` — Rivet (`rivet-dev/rivet`, Apache-2.0), shallow clone at `aa8800b` (2.3.27): researched for `features/deployment-rivet.md`. Actor docs in `docs/actors/content/docs` (`limits.mdx`, `lifecycle.mdx`, `sqlite.mdx`, `schedule.mdx`), self-hosting in `self-host/` (`control-plane/{vm,kubernetes}`, `workers/docker-compose`).
- `/Users/alex/Projects/Personal/coss` — coss ui (`cosscom/coss`, **AGPL-3.0**: never copy its code into pikit; port the look only: sizes, radii, borders, shadows, contrast), sparse checkout of `packages/ui/src/components` (`input.tsx`, `button.tsx`, `switch.tsx`, `badge.tsx`, `field.tsx`, `select.tsx`): the reference for the dashboard's and the chat's controls (32px inputs and buttons, `rounded-lg`, outline secondary, a dark primary).
- `/Users/alex/Projects/Personal/gondolin` — Gondolin (`earendil-works/gondolin`, Apache-2.0), checked out at tag v0.13.0 (detached; npm `@earendil-works/gondolin` 0.13.0, execution-gondolin's): `docs/sdk-vm.md`, `docs/vfs.md`, `docs/secrets.md`, `docs/network.md`, `docs/limitations.md`, `host/examples/pi-gondolin.ts`, `guest/image/init` (mount order), `guest/src/sandboxd/main.zig` (exec: no process group, no kill).
- `/Users/alex/Projects/Personal/celld-ref` — celld (`denoland/celld`, Apache-2.0, beta), shallow clone at v0.6.2: `docs/README.md` (operating a fleet, env vars, deploy/poll, shutdown), `docs/guarantees.md`, `crates/celld/deploy.rs` (config keys it accepts, rules, `vars`), `fleet.rs` (`deploy --json`, `diagnose`), `protocol.rs` (`DeployPointer`: what deployment-celld's rollback writes back), `dev.rs` (`.dev.vars`, watch). A local darwin `celld` and `rustfs` for end-to-end checks go in the worktree's `.tools/` (gitignored).
- `/Users/alex/Projects/Personal/layerfs` — LayerFS (`Ephemeral-AI-Lab/layerfs`, MIT), shallow clone at `6731017` (1.1.0; 2.0.0 on branch `layerfs_v2_0_0`): researched for [workspace snapshots](features/workspace-snapshots.md). `docs/general/concepts.md` (Store = one local SQLite, Workspace = FUSE or materialized view, commit per Bash call), `docs/general/cluster_one_handbook.md` (its S3 backend was deleted; SQLite is the only provider), `plugins/pi-layerfs/README.md` (a Pi coding-agent extension; Disposable Store: no crash durability).
- `/Users/alex/Projects/Personal/open-orange` — OpenOrange (`rivet-dev/open-orange`, Apache-2.0), shallow clone at `f8d1398` (after v1.0.2, 2026-11-16): Cloudflare Workers and Durable Objects run unchanged on Node.js over Rivet Actors. Researched as a possible third `durable` deployment beside Cloudflare and celld. `docs/modules/durable-objects.mdx` (compatibility, limits, 10 s idle, emulated hibernation), `docs/modules/sandbox.mdx` (`ctx.container` runs only `cloudflare/sandbox` images on E2B/Daytona/agentOS/local), `docs/deploy.mdx`, `docs/migrate.mdx`, `src/config/load-wrangler.ts` (which wrangler keys and rules it accepts), `docs-internal/specs/open-orange.md`.
- `/Users/alex/Projects/Personal/sandbox-sdk` — Cloudflare Sandbox SDK (`cloudflare/sandbox-sdk`, Apache-2.0), shallow clone at tag `@cloudflare/sandbox@1.0.3`: researched for execution-cloudflare-sandbox. 1.x has no `getSandbox` or `Sandbox` base class (0.x had): a sandbox is your Durable Object using the native `ctx.container` (`docs/architecture.md`, `examples/workspace`, `examples/process-workspace`, `packages/sandbox/src/files`). The native `Container` type is in `wrangler types`' output (`tests/workerd/worker-configuration.d.ts`).

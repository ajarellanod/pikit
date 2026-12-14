import { type AppContext, BACKGROUND_CONTEXT, type Context, defineComponent, type Pikit } from "@pikit/core";
import type { JsonValue } from "@pikit/contracts";
import Type, { type Static } from "typebox";
import { contentRoute } from "./content.ts";
import { createEditorTool } from "./editor-tool.ts";
import { guestClient, handleGuest, type GuestCall, type GuestAnswer } from "./guests.ts";
import { type Ask, createService } from "./service.ts";
import { createArtifactStore } from "./store.ts";
import { createTickets, type Tickets } from "./tickets.ts";
import type { Action, Result } from "./types.ts";
import { createShareTool } from "./share-tool.ts";
import { ArtifactSaveUncertain, createArtifactTool } from "./upload.ts";

const KEY = "artifacts-sql:index";
const CALL = "artifacts-sql.run";
const GUEST = "artifacts-sql.guests";
const Config = Type.Object({
  domains: Type.Array(Type.String({ minLength: 1, maxLength: 253 }), { default: [], uniqueItems: true }),
  publicUrlKey: Type.String({ default: "PIKIT_PUBLIC_URL" }),
});

/** Both Apps use the same policy. Only the index actor sees the metadata database; bytes never cross its mailbox. */
function setupService(pikit: Pikit, config: Static<typeof Config>) {
  const { domains } = config;
  const mailbox = pikit.use("actor.mailbox");
  const blobs = pikit.use("storage.blob");
  const secrets = pikit.use("secrets");
  const projects = pikit.useOptional("projects");
  const principals = pikit.useOptional("principals");
  let origin: string;
  let tickets: Tickets;
  const ask: Ask = async (action, ctx) => await mailbox.get().call(KEY, CALL, action as unknown as JsonValue, ctx) as unknown as Result;
  const blob = () => blobs.get().namespace("artifacts-sql");
  const common = { ask, domains, blob, tickets: () => tickets };
  const { service, audience, membership } = createService({ ...common, projects: () => projects.get(), principals: () => principals.get() });
  service.guests = guestClient(async (action, ctx) => await mailbox.get().call(KEY, GUEST, action, ctx) as GuestAnswer, common.tickets, domains[0]!);
  pikit.provide("artifacts", service);
  pikit.provideKeyed("http.route", "GET /artifact-content/*", contentRoute({ ...common, audience }));
  return {
    ask, audience, membership, blob, service, origin: () => origin, principals: () => principals.get(), projects: () => projects.get(),
    async start() {
      const app = new URL((await secrets.get().get(config.publicUrlKey)) || "http://localhost:8787");
      if (app.protocol !== "https:" && !(app.protocol === "http:" && ["localhost", "127.0.0.1"].includes(app.hostname))) throw new Error("artifacts-sql: invalid application origin");
      origin = app.origin;
      if (!domains[0] || domains.some((host) => host === app.hostname || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host))) {
        throw new Error("artifacts-sql: configure domains with isolated content hosts, never the chat hostname");
      }
      tickets = await createTickets((await secrets.get().get("CHANNEL_WEB_AUTH_SECRET")) ?? "", domains[0]);
    },
  };
}

export const worker = defineComponent({
  name: "artifacts-sql-worker",
  config: Config,
  setup(pikit, config) {
    const { start } = setupService(pikit, config);
    return { start };
  },
});

export default defineComponent({
  name: "artifacts-sql",
  config: Config,
  setup(pikit, config) {
    const { start, ask, audience, membership, blob, origin, principals, projects, service } = setupService(pikit, config);
    const email = pikit.useOptional("email.send");
    const sql = pikit.use("storage.sql");
    const inbox = pikit.use("actor.inbox");
    pikit.use("execution");
    pikit.useOptional("workspace");
    let app: AppContext;
    const within = (context: Context) => app.derive(() => context);
    // Internal and trusted: the project an artifact is shared with, for a project conversation's check only.
    async function projectOf(id: string, ctx: AppContext) {
      const result = await ask({ op: "project", id }, ctx);
      return result.ok && "project" in result ? result.project : undefined;
    }
    const edit = createEditorTool({ service, origin, within, principals, projects, projectOf });
    pikit.provideKeyed("agent.tool", "artifact_edit", { ...edit, replay: "unsafe", summary: "Creates, reads and revises documents in Markdown, private or in a project" });
    const share = createShareTool({ service, origin, within, principals, projects });
    pikit.provideKeyed("agent.tool", "artifact_share", { ...share, replay: "unsafe", summary: "Shares an owned artifact with people by email or with the conversation's project" });
    const save = createArtifactTool({
      blob, origin, within, principals, projects, membership,
      // upload.ts resolves the caller and, for a revision, rechecks project membership after staging.
      audience,
      async save(action: Action, ctx) {
        const result = await ask(action, ctx).catch(() => {
          throw new ArtifactSaveUncertain("artifact_save: the confirmation was lost; check your library before retrying");
        });
        if (!result.ok) throw new Error(`artifact_save: ${result.error}`);
        if (!("artifact" in result)) throw new Error("artifact_save: unexpected response");
        return { id: result.artifact.id, version: result.artifact.version };
      },
    });
    pikit.provideKeyed("agent.tool", "artifact_save", { ...save, replay: "unsafe", summary: "Saves a workspace directory as an HTML artifact or gallery, private or in a project" });
    return {
      async start(ctx) {
        await start();
        app = ctx.derive(() => BACKGROUND_CONTEXT);
        let store: ReturnType<typeof createArtifactStore> | undefined;
        function index(key: string) {
          if (key !== KEY) throw new Error("artifacts-sql: wrong actor");
          return store ??= createArtifactStore(sql.get());
        }
        inbox.get().answer(GUEST, async (key, message, ctx) => handleGuest(index(key).transaction, origin(), email.get(), message as GuestCall, ctx));
        inbox.get().answer(CALL, async (key, message) => {
          const action = message as unknown as Action;
          if (action?.op === "resolve" && "guest" in action && (!email.get() || !origin().startsWith("https://"))) return { ok: false, error: "not_found" };
          return await index(key).run(action) as unknown as JsonValue;
        });
      },
    };
  },
});

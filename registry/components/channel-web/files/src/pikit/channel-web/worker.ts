/**
 * channel-web's Worker half, on Cloudflare (SPEC §4.1, C1): the same routes as a server's
 * (`routes.ts`, `admin-routes.ts`), served by the Worker's App, over the remote backend (`remote.ts`:
 * each conversation's object), `conversations.directory` (its Worker half: the lists, titles, states,
 * and who may see a chat, asked before any object is called) and the remote accounts
 * (every call to the accounts actor, `channel-web:accounts`, but a session the signed cookie cache
 * vouches for, checked here). The page's files are bundled in (`chat-files.ts`).
 *
 * It needs `secrets` (`CHANNEL_WEB_AUTH_SECRET`, to check the cookie cache; `PIKIT_PUBLIC_URL` when
 * set), `actor.mailbox` (actors-do) and `conversations.directory`; `admin.auth` for the operator's routes; for projects, the
 * stores' Worker halves (`projects`, and `space.files`, `memory`, `principals`, `document.convert` when
 * given), whose routes run here (`project-routes.ts`). The page's config
 * (`GET /chat/api/config`: the sign-in methods, the live sign-up mode, whether email is sent) is the
 * accounts actor's, whose App holds the accounts, their secrets and `email.send`: one call
 * (`channel-web.config`), its answer kept `CONFIG_CACHE_MS`. So is the agent Routing would choose for a
 * user's new chat (`ChatMe.suggestedAgent`): the routers are that App's (`channel-web.routed`), one call
 * per `/chat/api/me` when users may pick an assistant.
 *
 * `component.json`'s `apps.worker` names this export (`worker`): `pikit add` puts it in
 * `export const worker` of pikit.config.ts, under its own config key, `channel-web-worker`.
 */

import { type AppContext, defineComponent } from "@pikit/core";
import { linkOrigin, publicUrlOf } from "./accounts/links.ts";
import type { Accounts } from "./accounts/types.ts";
import { provideAdminRoutes } from "./admin-routes.ts";
import type { ChatConfig } from "./api.ts";
import { avatarHosts, createAssets } from "./assets.ts";
import { provideArtifactAdminRoutes } from "./artifact-admin-routes.ts";
import { provideArtifactRoutes } from "./artifact-routes.ts";
import { ACCOUNTS_KEY, CALL } from "./calls.ts";
import { CHAT_FILES } from "./chat-files.ts";
import { AUTH_SECRET, Config, configProblem, MIN_AUTH_SECRET, PUBLIC_URL } from "./config.ts";
import { provideProjectRoutes } from "./project-routes.ts";
import { createRemoteBackend } from "./remote.ts";
import { provideRoutes } from "./routes.ts";
import { type AccountsWiring, BETTER_AUTH } from "./wiring.ts";

export const WORKER_NAME = "channel-web-worker";

/** How long the Worker keeps the accounts actor's page config: a sign-up mode changed live shows within it. */
export const CONFIG_CACHE_MS = 10_000;

/** The Worker's half, its accounts made by `wiring` (better-auth's remote, or a test's double). */
export function createChannelWebWorker(wiring: AccountsWiring = BETTER_AUTH) {
  return defineComponent({
    name: WORKER_NAME,
    config: Config,
    setup(pikit, config) {
      const secrets = pikit.use("secrets");
      const mailbox = pikit.use("actor.mailbox");
      const directory = pikit.use("conversations.directory");
      const auth = pikit.useOptional("admin.auth");
      // Projects (project-routes.ts): the stores' Worker halves give them here, where the routes run.
      const projects = pikit.useOptional("projects");
      const spaceFiles = pikit.useOptional("space.files");
      const memory = pikit.useOptional("memory");
      const principals = pikit.useOptional("principals");
      const convert = pikit.useOptional("document.convert");
      const artifacts = pikit.useOptional("artifacts");
      const assets = createAssets(CHAT_FILES, () => avatarHosts(config.signIn.social), () => artifacts.get()?.domains[0]);
      const backend = createRemoteBackend(() => mailbox.get());
      let accounts: Accounts | undefined;
      let publicUrl: string | undefined;
      /** The accounts actor's last answer: the value only, never a promise another request awaits. */
      let cached: { at: number; value: ChatConfig } | undefined;

      const chatConfig = async (ctx: AppContext): Promise<ChatConfig> => {
        const now = ctx.clock.now();
        if (cached !== undefined && now - cached.at < CONFIG_CACHE_MS) return cached.value;
        const value = (await mailbox.get().call(ACCOUNTS_KEY, CALL.config, {}, ctx)) as unknown as ChatConfig;
        cached = { at: now, value };
        return value;
      };
      const accountsNow = (): Accounts => {
        if (accounts === undefined) throw new Error("channel-web: the accounts are not running here");
        return accounts;
      };

      // A user's messages are counted where every one of them passes: the accounts actor.
      const rate = async (userId: string, ctx: AppContext): Promise<number | undefined> =>
        ((await mailbox.get().call(ACCOUNTS_KEY, CALL.rate, { userId }, ctx)) as { retryAfter?: number }).retryAfter;

      // The routers are the objects' App's, not this one's: the accounts actor's dry run.
      const routed = async (userId: string, ctx: AppContext): Promise<string | undefined> =>
        ((await mailbox.get().call(ACCOUNTS_KEY, CALL.routed, { userId }, ctx)) as { agent?: string }).agent;

      provideArtifactRoutes(pikit, { accounts: accountsNow, artifacts: () => artifacts.get() });
      provideArtifactAdminRoutes(pikit, { auth, accounts: accountsNow, artifacts: () => artifacts.get(), projects: () => projects.get() });
      const projectAccess = provideProjectRoutes(pikit, {
        services: { projects: () => projects.get(), files: () => spaceFiles.get(), memory: () => memory.get(), principals: () => principals.get(), convert: () => convert.get() },
        accounts: accountsNow,
        backend: () => backend,
        directory: () => directory.get(),
        chatConfig,
      });
      provideRoutes(pikit, {
        artifacts: () => artifacts.get() !== undefined,
        accounts: accountsNow,
        backend: () => backend,
        directory: () => directory.get(),
        principals: () => principals.get(),
        config,
        chatConfig,
        limits: () => "durable",
        rate,
        routed,
        assets,
        projects: projectAccess,
      });
      // The Worker's host is its route's: Cloudflare routes by it, so a client cannot make it another's.
      provideAdminRoutes(pikit, { auth, accounts: accountsNow, directory: () => directory.get(), projects: projectAccess, origin: (request) => linkOrigin(request.url, publicUrl, true) });

      return {
        async start(ctx) {
          const problem = configProblem(config);
          if (problem !== undefined) throw new Error(problem);
          const secret = (await secrets.get().get(AUTH_SECRET))?.trim() ?? "";
          if (secret.length < MIN_AUTH_SECRET) throw new Error(`channel-web: set ${AUTH_SECRET}, at least ${MIN_AUTH_SECRET} characters (a random one: openssl rand -base64 48)`);
          publicUrl = publicUrlOf(await secrets.get().get(PUBLIC_URL));
          accounts = wiring.remote({ mailbox: () => mailbox.get(), config, secret, ...(publicUrl !== undefined && { publicUrl }) });
          if (assets.built()) ctx.logger.info("channel-web: the chat page is served at /chat/", { files: assets.size() });
          else ctx.logger.info("channel-web: no chat page is built; the API alone is served at /chat/api/");
        },
        stop() {
          accounts = undefined;
          cached = undefined;
        },
      };
    },
  });
}

export const worker = createChannelWebWorker();

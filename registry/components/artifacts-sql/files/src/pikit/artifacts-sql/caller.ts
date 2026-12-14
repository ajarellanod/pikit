import {
  CONVERSATION, describeConversation, isDashboardRequest, isProjectId, type Principal, type Principals, principalKey, ProjectError,
  type ProjectStore, RUN_REQUESTS, samePrincipal,
} from "@pikit/contracts";
import type { AppContext } from "@pikit/core";

export type ArtifactTool = "artifact_save" | "artifact_edit" | "artifact_share";

/** Who a tool acts for, from the run (never from tool input), and who else can read the conversation. */
export type ArtifactCaller = {
  /** The owner principal key: `web:<user>` (also for a linked channel identity) or `dashboard:<operator>`. */
  who: string;
  /** The conversation's agent, trusted run data, recorded as the creating assistant. */
  assistant?: string;
  /** Only the caller reads this conversation: their personal web chat, their own dashboard chat, a direct message. */
  private: boolean;
  /** The id of the project whose space the conversation is in, when the caller is a current member of it
   * (not archived, not removed). Never set for a private conversation. */
  project?: string;
};

export const NO_WEB_ACCOUNT = "sign in to Neural Chat once with the same email as this chat account, then try again";

/**
 * One function for both tools. Every request of the run, steers included, has the same sender:
 * - `web`: a signed-in Neural Chat user, `web:<id>`;
 * - `dashboard`: an operator in their own dashboard conversation (`dashboard:operator:<id>`), `dashboard:<id>`;
 *   a dashboard follow-up into another channel's conversation is refused;
 * - any other channel (Google Chat): the web account `principals` links to the sender by a verified email.
 * A conversation is private for its personal web chat, the operator's own dashboard chat, or a channel's direct
 * message (its describer says "Direct message"). Any other conversation's project is the one whose space is the
 * conversation's space (`ConversationRef.space`, else its key) as the caller sees it through `projects.get`:
 * so only a current member gets one. `artifact_edit` needs a private conversation or a project's.
 * Delegated runs never act.
 */
export async function artifactCaller(
  ctx: AppContext, tool: ArtifactTool, principals?: () => Principals | undefined, projects?: () => ProjectStore | undefined,
): Promise<ArtifactCaller> {
  const requests = await ctx.value(RUN_REQUESTS)?.list(ctx);
  const sender = requests?.[0]?.sender;
  const ref = ctx.value(CONVERSATION);
  const dashboard = sender?.channel === "dashboard";
  if (!sender?.id || !sender.channel || ref?.origin ||
      !requests?.every(({ sender: other, requestId }) => other && samePrincipal(sender, other) && isDashboardRequest(requestId) === dashboard)) {
    throw new Error(`${tool} needs one signed-in sender acting directly`);
  }
  const assistant = ref?.agent ? { assistant: ref.agent } : {};
  if (dashboard) {
    // admin-api's operatorSpace. Runtime refs carry the channel and space, not the registry's owner.
    if (ref?.channel !== "dashboard" || ref.space !== `dashboard:operator:${sender.id}`) throw new Error(`${tool}: use your own dashboard conversation`);
    return { who: principalKey(sender), ...assistant, private: true };
  }
  // Asked only for a conversation that may be shared.
  let store: ProjectStore | undefined;
  const space = ref?.space ?? ref?.key;
  /** Unknown or not the caller's: none. An outage refuses rather than guessing who may read. */
  async function projectOf(identities: Principal[]): Promise<string | undefined> {
    if (!store || !space) return undefined;
    const project = await store.get(space, { kind: "people", principals: identities.slice(0, 20) }, ctx).catch((error: unknown) => {
      if (error instanceof ProjectError && error.code === "not_found") return undefined;
      ctx.abortSignal?.throwIfAborted();
      throw new Error(`${tool}: projects are unavailable; try again later`);
    });
    return project && project.space === space && isProjectId(project.id) && project.archivedAt === undefined && project.removedAt === undefined
      ? project.id : undefined;
  }
  if (sender.channel === "web") {
    const who = principalKey(sender);
    // Project transcripts and tool history can be read by others, even with one active sender.
    if (ref?.channel === "web" && ref.space === who) return { who, ...assistant, private: true };
    store = projects?.();
    if (tool === "artifact_edit" && !store) throw new Error("artifact_edit: use your own personal Neural Chat chat or a chat of a project you are in");
    const self = { channel: "web", id: sender.id };
    const directory = store && principals?.();
    const identities = !directory ? [self] : await directory.of(self, ctx).catch(() => {
      ctx.abortSignal?.throwIfAborted();
      throw new Error(`${tool}: the people directory is unavailable; try again later`);
    });
    const project = await projectOf(identities);
    if (tool === "artifact_edit" && !project) throw new Error("artifact_edit: use your own personal Neural Chat chat or a chat of a project you are in");
    return { who, ...assistant, private: false, ...(project && { project }) };
  }
  if (ref?.channel !== sender.channel) throw new Error(`${tool} needs the sender's own conversation`);
  store = projects?.();
  // Without projects nothing but artifact_edit depends on it: false is the conservative answer.
  const direct = (tool === "artifact_edit" || !!store) && (await describeConversation(ctx, ref.key))?.detail === "Direct message";
  if (tool === "artifact_edit" && !direct && !store) {
    throw new Error("artifact_edit: use a direct message with the assistant or a project's space, not a shared space or group chat");
  }
  const directory = principals?.();
  if (!directory) throw new Error(`${tool}: ${NO_WEB_ACCOUNT}`);
  const identities = await directory.of({ channel: sender.channel, id: sender.id }, ctx).catch(() => {
    ctx.abortSignal?.throwIfAborted();
    throw new Error(`${tool}: the people directory is unavailable; try again later`);
  });
  const accounts = identities.filter(each => each.channel === "web" && each.id);
  const unique = accounts.filter((each, i) => accounts.findIndex(other => samePrincipal(each, other)) === i);
  if (unique.length === 0) throw new Error(`${tool}: ${NO_WEB_ACCOUNT}`);
  if (unique.length > 1) throw new Error(`${tool}: this chat account matches more than one Neural Chat account`);
  const who = principalKey(unique[0]!);
  if (direct) return { who, ...assistant, private: true };
  const project = await projectOf(identities);
  if (tool === "artifact_edit" && !project) {
    throw new Error("artifact_edit: use a direct message with the assistant or a project's space, not a shared space or group chat");
  }
  return { who, ...assistant, private: false, ...(project && { project }) };
}

export function artifactLink(origin: string, who: string, id: string) {
  const path = who.startsWith("dashboard:") ? "/admin/artifacts-sql/" : "/chat/#/artifacts/";
  return `${origin.replace(/\/$/, "")}${path}${encodeURIComponent(id)}`;
}

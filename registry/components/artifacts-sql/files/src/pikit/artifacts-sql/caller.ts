import { CONVERSATION, describeConversation, isDashboardRequest, type Principals, principalKey, RUN_REQUESTS, samePrincipal } from "@pikit/contracts";
import type { AppContext } from "@pikit/core";

export type ArtifactTool = "artifact_save" | "artifact_edit";

/** Who a tool acts for, from the run (never from tool input), and whether the conversation is theirs alone. */
export type ArtifactCaller = {
  /** The owner principal key: `web:<user>` (also for a linked channel identity) or `dashboard:<operator>`. */
  who: string;
  /** The conversation's agent, trusted run data, recorded as the creating assistant. */
  assistant?: string;
};

export const NO_WEB_ACCOUNT = "sign in to Neural Chat once with the same email as this chat account, then try again";

/**
 * One function for both tools. Every request of the run, steers included, has the same sender:
 * - `web`: a signed-in Neural Chat user, `web:<id>`;
 * - `dashboard`: an operator in their own dashboard conversation (`dashboard:operator:<id>`), `dashboard:<id>`;
 *   a dashboard follow-up into another channel's conversation is refused;
 * - any other channel (Google Chat): the web account `principals` links to the sender by a verified email.
 * `artifact_edit` also needs a conversation private to the caller: their personal web chat, their own
 * dashboard chat, or a channel's direct message (its describer says "Direct message"). Delegated runs never act.
 */
export async function artifactCaller(ctx: AppContext, tool: ArtifactTool, principals?: () => Principals | undefined): Promise<ArtifactCaller> {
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
    return { who: principalKey(sender), ...assistant };
  }
  if (sender.channel === "web") {
    const who = principalKey(sender);
    // Project transcripts and tool history can be read by others, even with one active sender.
    if (tool === "artifact_edit" && (ref?.channel !== "web" || ref.space !== who)) throw new Error("artifact_edit: use your own personal Neural Chat chat outside a project");
    return { who, ...assistant };
  }
  if (ref?.channel !== sender.channel) throw new Error(`${tool} needs the sender's own conversation`);
  if (tool === "artifact_edit" && (await describeConversation(ctx, ref.key))?.detail !== "Direct message") {
    throw new Error("artifact_edit: use a direct message with the assistant, not a shared space or group chat");
  }
  const directory = principals?.();
  if (!directory) throw new Error(`${tool}: ${NO_WEB_ACCOUNT}`);
  const accounts = (await directory.of({ channel: sender.channel, id: sender.id }, ctx).catch(() => {
    ctx.abortSignal?.throwIfAborted();
    throw new Error(`${tool}: the people directory is unavailable; try again later`);
  })).filter(each => each.channel === "web" && each.id);
  const unique = accounts.filter((each, i) => accounts.findIndex(other => samePrincipal(each, other)) === i);
  if (unique.length === 0) throw new Error(`${tool}: ${NO_WEB_ACCOUNT}`);
  if (unique.length > 1) throw new Error(`${tool}: this chat account matches more than one Neural Chat account`);
  return { who: principalKey(unique[0]!), ...assistant };
}

export function artifactLink(origin: string, who: string, id: string) {
  const path = who.startsWith("dashboard:") ? "/admin/artifacts-sql/" : "/chat/#/artifacts/";
  return `${origin.replace(/\/$/, "")}${path}${encodeURIComponent(id)}`;
}

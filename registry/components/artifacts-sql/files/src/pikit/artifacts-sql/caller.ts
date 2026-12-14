import { CONVERSATION, isDashboardRequest, principalKey, RUN_REQUESTS, samePrincipal } from "@pikit/contracts";
import type { Context } from "@pikit/core";

/** Every request, including steers, must agree. A dashboard follow-up in a user's chat is not the operator's own conversation. */
export async function artifactCaller(ctx: Context, tool: "artifact_save" | "artifact_edit") {
  const requests = await ctx.value(RUN_REQUESTS)?.list(ctx);
  const sender = requests?.[0]?.sender;
  const ref = ctx.value(CONVERSATION);
  if (!sender?.id || ref?.origin || (sender.channel !== "web" && sender.channel !== "dashboard") ||
      !requests?.every(({ sender: other, requestId }) => other && samePrincipal(sender, other) && isDashboardRequest(requestId) === (sender.channel === "dashboard"))) {
    throw new Error(`${tool} needs one signed-in web sender or dashboard operator acting directly.`);
  }
  const who = principalKey(sender);
  if (sender.channel === "dashboard") {
    // admin-api's operatorSpace. Runtime refs carry the channel and space, not the registry's owner.
    if (ref?.channel !== "dashboard" || ref.space !== `dashboard:operator:${sender.id}`) {
      throw new Error(`${tool}: use your own dashboard conversation`);
    }
  } else if (tool === "artifact_edit" && (ref?.channel !== "web" || ref.space !== who)) {
    // Project transcripts and tool history can be read by others, even with one active sender.
    throw new Error("artifact_edit: use your own personal web chat outside a project");
  }
  return { who, ...(ref?.agent && { assistant: ref.agent }) };
}

export function artifactLink(origin: string, who: string, id: string) {
  const path = who.startsWith("dashboard:") ? "/admin/artifacts-sql/" : "/chat/#/artifacts/";
  return `${origin.replace(/\/$/, "")}${path}${encodeURIComponent(id)}`;
}

import type { Context } from "@pikit/core";
import { RUN_REQUESTS } from "@pikit/contracts";

/** A shared chat can have several senders in the same run. Never guess whose private draft it is. */
export async function webCaller(ctx: Context): Promise<string> {
  const requests = await ctx.value(RUN_REQUESTS)?.list(ctx);
  const sender = requests?.[0]?.sender;
  if (sender?.channel !== "web" || !sender.id || !requests?.every(({ sender: other }) => other?.channel === "web" && other.id === sender.id)) {
    throw new Error("artifact_save needs one signed-in web sender; ask them to save in their own chat.");
  }
  return `web:${sender.id}`;
}

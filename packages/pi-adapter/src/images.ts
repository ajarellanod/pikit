/**
 * The images one model request carries, bounded (README.md, "Images in a request"). pi-durable keeps every image a
 * tool returned or a message carried in the conversation, and sends all of them with every request; nothing in
 * pi 1.6 reads a model's `inputLimits` (`maxRequestBytes`, `images.maxPerRequest`), and compaction counts an image
 * as ~1,200 tokens whatever its bytes. A thread that read 178 rendered frames sent 27 MB a request and ran its
 * Durable Object (128 MB) out of memory on every turn.
 *
 * The runtime selects `imagesExtension` in every conversation, after the agent's own extensions: its
 * `beforeRequest` hook (pi-durable runs hooks in selection order, so it sees what the others gave) sends the newest
 * images within a byte and a count budget, and replaces each older one, in place, by a line of text naming the file
 * to read again. Only that request changes; the stored transcript keeps every image.
 *
 * `boundImages` is a pure function of the messages: images replayed oldest first; whenever the kept ones pass a
 * trigger (bytes or count), the oldest are left out until they are back under the target. The cut is always a
 * prefix of the images, and it only moves once the newer images add `trigger - target` again: between two moves
 * every request begins the same, and so does the provider's prompt cache (OpenCode's `boundImages`, Claude Code's
 * media cap).
 */

import type { ImageContent, Message, TextContent } from "@earendil-works/pi-ai";
import { defineExtension, type Extension, GenerationTask, hook } from "@earendil-works/pi-durable";
import type { Logger } from "@pikit/core";

/** How many images a model request carries, and how many bytes of them. */
export interface ImageBudget {
  /** Kept base64 bytes past which the oldest images are left out... */
  readonly triggerBytes: number;
  /** ...until the kept ones are at most this. */
  readonly targetBytes: number;
  /** Kept images past which the oldest are left out... */
  readonly triggerCount: number;
  /** ...until at most this many are kept. */
  readonly targetCount: number;
}

/**
 * A request's images, bounded for a Durable Object's 128 MB: the request body is built in memory beside the
 * conversation's history. 8 MiB / 4 MiB keeps tens of rendered frames and moves the cut once per ~4 MiB of new
 * images. 100 images is Anthropic's limit for its 200k-window models (600 for the others), 20 below it for the
 * same hysteresis.
 */
export const DEFAULT_IMAGE_BUDGET: ImageBudget = {
  triggerBytes: 8 * 1024 * 1024,
  targetBytes: 4 * 1024 * 1024,
  triggerCount: 100,
  targetCount: 80,
};

/** Why `budget` is not one (each field an integer, at least 1; each target below its trigger), or `undefined`. */
export function imageBudgetProblem(budget: ImageBudget): string | undefined {
  for (const field of ["triggerBytes", "targetBytes", "triggerCount", "targetCount"] as const) {
    const value = budget[field];
    if (!Number.isSafeInteger(value) || value < 1) return `${field} must be an integer, at least 1 (got ${String(value)})`;
  }
  if (budget.targetBytes >= budget.triggerBytes) return `targetBytes (${budget.targetBytes}) must be below triggerBytes (${budget.triggerBytes})`;
  if (budget.targetCount >= budget.triggerCount) return `targetCount (${budget.targetCount}) must be below triggerCount (${budget.triggerCount})`;
  return undefined;
}

/** The text an image left out becomes; `seen` when the model answered after it. */
export function omittedImageText(path: string | undefined, seen: boolean): string {
  const what = path === undefined ? "" : `: ${path}`;
  return seen
    ? `[Earlier image left out of this request to keep it small${what}. You saw it before, and what you concluded from it still stands. Look at it again only if you need it now, one file at a time: every image you read pushes older ones out.]`
    : `[Image left out of this request to keep it small${what}. You have not seen it: newer images filled the room. If you need it, read it again on its own.]`;
}

export interface BoundedImages {
  readonly messages: readonly Message[];
  /** Images left out, and their base64 bytes. */
  readonly omitted: number;
  readonly omittedBytes: number;
}

/** `messages` with their oldest images left out to fit `budget`; the same array when nothing is. */
export function boundImages(messages: readonly Message[], budget: ImageBudget = DEFAULT_IMAGE_BUDGET): BoundedImages {
  const sizes: number[] = [];
  for (const message of messages) for (const image of imagesOf(message)) sizes.push(image.data.length);
  let cut = 0;
  let bytes = 0;
  let count = 0;
  for (const size of sizes) {
    bytes += size;
    count += 1;
    if (bytes <= budget.triggerBytes && count <= budget.triggerCount) continue;
    while (cut < sizes.length && (bytes > budget.targetBytes || count > budget.targetCount)) {
      bytes -= sizes[cut] as number;
      count -= 1;
      cut += 1;
    }
  }
  if (cut === 0) return { messages, omitted: 0, omittedBytes: 0 };

  const paths = toolPaths(messages);
  const lastAnswer = messages.findLastIndex((message) => message.role === "assistant");
  let index = 0;
  let omittedBytes = 0;
  const out = messages.map((message, at): Message => {
    if (message.role === "assistant" || typeof message.content === "string") return message;
    const images = message.content.filter((content) => content.type === "image").length;
    if (images === 0 || index >= cut) {
      index += images;
      return message;
    }
    const path = message.role === "toolResult" ? paths.get(message.toolCallId) : undefined;
    const content = message.content.map((part): TextContent | ImageContent => {
      if (part.type !== "image" || index++ >= cut) return part;
      omittedBytes += part.data.length;
      return { type: "text", text: omittedImageText(path, at < lastAnswer) };
    });
    return { ...message, content } as Message;
  });
  return { messages: out, omitted: cut, omittedBytes };
}

function imagesOf(message: Message): ImageContent[] {
  if (message.role === "assistant" || typeof message.content === "string") return [];
  return message.content.flatMap((content) => (content.type === "image" ? [content] : []));
}

/** Each tool call's `path` argument (`read`'s), by call id: where an image left out can be read again. */
function toolPaths(messages: readonly Message[]): Map<string, string> {
  const paths = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const content of message.content) {
      if (content.type !== "toolCall") continue;
      const path = (content.arguments as { path?: unknown } | undefined)?.path;
      if (typeof path === "string" && path !== "") paths.set(content.id, path);
    }
  }
  return paths;
}

/** The runtime's extension every conversation selects last (`runtime.ts`): reserved name, never a provided one's. */
export const REQUEST_IMAGES_EXTENSION = "pikit.request-images";

/** The extension bounding each model request's images by `budget`; each request that left some out is logged (info). */
export function imagesExtension(budget: ImageBudget, logger: Logger): Extension {
  return defineExtension({
    name: REQUEST_IMAGES_EXTENSION,
    hooks: [
      hook(GenerationTask, {
        beforeRequest: (request, api) => {
          const bounded = boundImages(request.messages, budget);
          if (bounded.omitted === 0) return undefined;
          logger.info("older images left out of a model request", { conversation: String(api.conversationId), omitted: bounded.omitted, omittedBytes: bounded.omittedBytes });
          return { messages: bounded.messages };
        },
      }),
    ],
  });
}

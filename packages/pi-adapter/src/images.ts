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
 *
 * `dropBrokenImages` runs first: an image that is not a whole file of its type (a `read` that ran while the command
 * writing the file was still at it, which pi runs at the same time when the model calls both in one turn) makes
 * the provider refuse every request of the conversation (Anthropic: 400 "Could not process image"), as the history
 * carries it to every one. It goes as a text saying so; the stored transcript keeps it, and every request leaves it
 * out the same way.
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

/** The text a broken image becomes (`dropBrokenImages`). */
export function brokenImageText(path: string | undefined, mimeType: string): string {
  const what = path === undefined ? "" : ` (${path})`;
  return `[Image left out of this request: it was not a complete ${mimeType} file when it was read${what}, probably because it was still being written. If you need it, read it again on its own, once the command that writes it has finished.]`;
}

/**
 * Whether `image` is not a whole file of its `mimeType` (PNG, JPEG, GIF, WebP; another type is never judged): its
 * base64 does not decode, its first bytes are not the type's signature, or its end is missing (PNG's `IEND` chunk,
 * JPEG's end-of-image marker, GIF's trailer, WebP's RIFF size). Only the first and last bytes are decoded.
 */
export function isBrokenImage(image: ImageContent): boolean {
  const type = image.mimeType.split(";")[0]?.trim().toLowerCase();
  if (type !== "image/png" && type !== "image/jpeg" && type !== "image/gif" && type !== "image/webp") return false;
  const data = image.data;
  if (data.length < 16 || data.length % 4 !== 0) return true;
  let head: number[];
  let tail: number[];
  try {
    head = bytesOf(data.slice(0, 16));
    tail = bytesOf(data.slice(Math.max(0, data.length - 88)));
  } catch {
    return true;
  }
  const starts = (...signature: number[]) => signature.every((byte, at) => head[at] === byte);
  const endsWithin = (...marker: number[]) => tail.some((_, at) => marker.every((byte, i) => tail[at + i] === byte));
  switch (type) {
    case "image/png":
      return !starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) || !endsWithin(0x49, 0x45, 0x4e, 0x44);
    case "image/jpeg":
      return !starts(0xff, 0xd8, 0xff) || !endsWithin(0xff, 0xd9);
    case "image/gif":
      return !starts(0x47, 0x49, 0x46, 0x38) || tail.at(-1) !== 0x3b;
    case "image/webp": {
      if (!starts(0x52, 0x49, 0x46, 0x46) || !(head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50)) return true;
      const declared = ((head[4] as number) | ((head[5] as number) << 8) | ((head[6] as number) << 16) | ((head[7] as number) << 24)) >>> 0;
      const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
      return (data.length / 4) * 3 - padding < declared + 8;
    }
  }
}

function bytesOf(base64: string): number[] {
  return Array.from(atob(base64), (char) => char.charCodeAt(0));
}

export interface CheckedImages {
  readonly messages: readonly Message[];
  /** Broken images left out, and their files (a tool call's `path`, when it had one). */
  readonly dropped: number;
  readonly paths: readonly string[];
}

/** `messages` with each broken image (`isBrokenImage`) a text in its place (`brokenImageText`); the same array when none is. */
export function dropBrokenImages(messages: readonly Message[]): CheckedImages {
  if (!messages.some((message) => imagesOf(message).some(isBrokenImage))) return { messages, dropped: 0, paths: [] };
  const toolPath = toolPaths(messages);
  const paths: string[] = [];
  let dropped = 0;
  const out = messages.map((message): Message => {
    if (message.role === "assistant" || typeof message.content === "string" || !message.content.some((part) => part.type === "image" && isBrokenImage(part))) return message;
    const path = message.role === "toolResult" ? toolPath.get(message.toolCallId) : undefined;
    const content = message.content.map((part): TextContent | ImageContent => {
      if (part.type !== "image" || !isBrokenImage(part)) return part;
      dropped += 1;
      if (path !== undefined) paths.push(path);
      return { type: "text", text: brokenImageText(path, part.mimeType) };
    });
    return { ...message, content } as Message;
  });
  return { messages: out, dropped, paths };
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

/**
 * The extension bounding each model request's images by `budget`, after leaving out the broken ones; each request
 * that left some out is logged (info; a broken image, warn).
 */
export function imagesExtension(budget: ImageBudget, logger: Logger): Extension {
  return defineExtension({
    name: REQUEST_IMAGES_EXTENSION,
    hooks: [
      hook(GenerationTask, {
        beforeRequest: (request, api) => {
          const checked = dropBrokenImages(request.messages);
          if (checked.dropped > 0) logger.warn("broken images left out of a model request", { conversation: String(api.conversationId), dropped: checked.dropped, paths: checked.paths });
          const bounded = boundImages(checked.messages, budget);
          if (bounded.omitted > 0) logger.info("older images left out of a model request", { conversation: String(api.conversationId), omitted: bounded.omitted, omittedBytes: bounded.omittedBytes });
          if (checked.dropped === 0 && bounded.omitted === 0) return undefined;
          return { messages: bounded.messages };
        },
      }),
    ],
  });
}

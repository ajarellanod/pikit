/**
 * The request's image budget (`images.ts`): the cut (`boundImages`: within the budget the same array, past a trigger
 * down to the target, the prefix stable between moves, the count cap, the text in place of an image, seen or not,
 * with its file), and through the runtime: every conversation's requests bounded by default or by `requestImages`,
 * after the agent's own extensions' hooks, the stored history untouched.
 */

import { afterEach, expect, test } from "bun:test";
import type { ImageContent, Message } from "@earendil-works/pi-ai";
import { AgentDoc, type ConversationId, defineExtension, defineTool, GenerationTask, hook } from "@earendil-works/pi-durable";
import { Type } from "typebox";
import type { DurableExtension, DurableTool } from "./agent.ts";
import { toChord } from "./context.ts";
import { createObserver } from "./observe.ts";
import { boundImages, brokenImageText, DEFAULT_IMAGE_BUDGET, dropBrokenImages, type ImageBudget, imageBudgetProblem, isBrokenImage, omittedImageText, REQUEST_IMAGES_EXTENSION } from "./images.ts";
import { durableId } from "./submissions.ts";
import { databaseFile, openWorker } from "./test-support.ts";
import { WHOLE_IMAGES } from "./testing/images.ts";
import { type ModelRequest, scriptedProvider } from "./testing/script.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

const MiB = 1024 * 1024;
const WHOLE = WHOLE_IMAGES;
const whole = (mimeType: keyof typeof WHOLE = "image/png"): ImageContent => ({ type: "image", data: WHOLE[mimeType], mimeType });
/** The file cut where a read of a file still being written would have stopped: its first `chars` of base64. */
const cut = (mimeType: keyof typeof WHOLE, chars: number): ImageContent => ({ type: "image", data: WHOLE[mimeType].slice(0, chars), mimeType });
const image = (bytes: number): ImageContent => ({ type: "image", data: "A".repeat(bytes), mimeType: "image/png" });
const user = (content: Extract<Message, { role: "user" }>["content"]): Message => ({ role: "user", content, timestamp: 1 });
const call = (id: string, path: string): Message =>
  ({
    role: "assistant",
    content: [{ type: "toolCall", id, name: "read", arguments: { path } }],
    api: "faux",
    provider: "faux",
    model: "scripted",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "toolUse",
    timestamp: 1,
  }) as Message;
const result = (id: string, ...images: ImageContent[]): Message => ({
  role: "toolResult",
  toolCallId: id,
  toolName: "read",
  content: [{ type: "text", text: "Read image file [image/png]" }, ...images],
  isError: false,
  timestamp: 1,
});
/** A user message, then `n` reads of one image of `bytes` each: `/frames/<i>.png`. */
const reads = (n: number, bytes = MiB): Message[] => [user("render it"), ...Array.from({ length: n }, (_, i) => [call(`c${i}`, `/frames/${i}.png`), result(`c${i}`, image(bytes))]).flat()];
type Parts = { type: string; text?: string }[];
const partsOf = (messages: readonly { role: string; content: unknown }[]): Parts => messages.flatMap((m) => (m.role === "assistant" || !Array.isArray(m.content) ? [] : (m.content as Parts)));
const images = (messages: readonly { role: string; content: unknown }[]) => partsOf(messages).filter((part) => part.type === "image");
const omitted = (messages: readonly { role: string; content: unknown }[]) =>
  partsOf(messages).flatMap((part) => (part.type === "text" && part.text?.includes("left out of this request") === true ? [part.text] : []));

test("a request within the budget goes as it is: the same array", () => {
  const messages = reads(8);
  const bounded = boundImages(messages);
  expect(bounded.messages).toBe(messages);
  expect(bounded).toMatchObject({ omitted: 0, omittedBytes: 0 });
});

test("past the byte trigger, the oldest images are left out down to the target, each a text in its place naming the file to read", () => {
  const messages = reads(9);
  const bounded = boundImages(messages);
  expect(bounded).toMatchObject({ omitted: 5, omittedBytes: 5 * MiB });
  expect(images(bounded.messages)).toHaveLength(4);
  expect(omitted(bounded.messages)).toEqual([0, 1, 2, 3, 4].map((i) => omittedImageText(`/frames/${i}.png`, true)));
  // The newest four are those kept, in their own results; every result keeps its call id and its text.
  const results = bounded.messages.filter((m) => m.role === "toolResult");
  expect(results.map((m) => m.content.some((c) => c.type === "image"))).toEqual([false, false, false, false, false, true, true, true, true]);
  expect(results.map((m) => m.toolCallId)).toEqual(Array.from({ length: 9 }, (_, i) => `c${i}`));
  expect(results.every((m) => m.content[0]?.type === "text" && m.content[0].text === "Read image file [image/png]")).toBe(true);
  // The messages it was given are untouched (the stored transcript never changes).
  expect(images(messages)).toHaveLength(9);
});

test("the cut moves only once the newer images add trigger - target again: between moves the request's prefix stays the same", () => {
  const cuts = [9, 10, 11, 12, 13, 14].map((n) => boundImages(reads(n)).omitted);
  expect(cuts).toEqual([5, 5, 5, 5, 5, 10]);
  // Request 13 begins as request 9 was sent: the provider's prompt cache holds.
  const nine = boundImages(reads(9)).messages;
  const thirteen = boundImages(reads(13)).messages;
  expect(JSON.stringify(thirteen.slice(0, nine.length))).toBe(JSON.stringify(nine));
});

test("past the count trigger, the oldest go down to the count target, whatever their bytes", () => {
  const bounded = boundImages(reads(101, 10));
  expect(bounded.omitted).toBe(DEFAULT_IMAGE_BUDGET.triggerCount + 1 - DEFAULT_IMAGE_BUDGET.targetCount);
  expect(images(bounded.messages)).toHaveLength(DEFAULT_IMAGE_BUDGET.targetCount);
});

test("an image the model has not answered after yet is said to be unseen, with its file", () => {
  // One read of a folder that returned nine frames: the model has seen none of them.
  const messages = [user("look at them"), call("c0", "/frames"), result("c0", ...Array.from({ length: 9 }, () => image(MiB)))];
  const bounded = boundImages(messages);
  expect(bounded.omitted).toBe(5);
  expect(omitted(bounded.messages)).toEqual(Array.from({ length: 5 }, () => omittedImageText("/frames", false)));
  expect(omittedImageText("/frames", false)).toContain("You have not seen it");
  expect(omittedImageText("/frames", true)).toContain("You saw it before");
});

test("an attachment of a person's message is left out too, without a file to name; a text-only message is kept as it is", () => {
  const messages = [user("plain text"), user([{ type: "text", text: "this one" }, image(9 * MiB)]), call("c0", "/a.png"), result("c0", image(MiB))];
  const bounded = boundImages(messages);
  expect(bounded.omitted).toBe(1);
  expect(bounded.messages[0]).toBe(messages[0]);
  expect(omitted(bounded.messages)).toEqual([omittedImageText(undefined, true)]);
  expect(omittedImageText(undefined, true)).toStartWith("[Earlier image left out of this request to keep it small. ");
  expect(images(bounded.messages)).toHaveLength(1);
});

test("a whole PNG, JPEG, GIF or WebP is not broken; one cut short, not its type, or not base64 is; another type is never judged", () => {
  for (const type of Object.keys(WHOLE) as (keyof typeof WHOLE)[]) {
    expect(isBrokenImage(whole(type))).toBe(false);
    // Cut at a whole base64 group (what a read of a file still being written gives): its end is missing.
    expect(isBrokenImage(cut(type, WHOLE[type].length - 8 - (WHOLE[type].length % 4)))).toBe(true);
  }
  // The production case (docs: a PNG read while ImageMagick wrote it): the signature, chunks, no IEND.
  expect(isBrokenImage(cut("image/png", 80))).toBe(true);
  expect(isBrokenImage({ ...whole("image/png"), mimeType: "image/jpeg" })).toBe(true);
  expect(isBrokenImage({ ...whole("image/png"), mimeType: "image/png; charset=binary" })).toBe(false);
  expect(isBrokenImage({ type: "image", data: "not base64 at all!!!", mimeType: "image/png" })).toBe(true);
  expect(isBrokenImage({ type: "image", data: "", mimeType: "image/gif" })).toBe(true);
  expect(isBrokenImage({ type: "image", data: "AAAA", mimeType: "image/bmp" })).toBe(false);
  // A WebP whose RIFF size says more than it holds.
  expect(isBrokenImage({ type: "image", data: WHOLE["image/webp"].replace("UklGRjIA", "UklGRjIB"), mimeType: "image/webp" })).toBe(true);
});

test("a broken image becomes a text in its place, naming its file; the whole ones and the other messages stay as they are; none broken, the same array", () => {
  const messages = [user([{ type: "text", text: "this one" }, cut("image/jpeg", 200)]), call("c0", "/work/ptop.png"), result("c0", cut("image/png", 80)), call("c1", "/work/ok.png"), result("c1", whole())];
  const checked = dropBrokenImages(messages);
  expect(checked).toMatchObject({ dropped: 2, paths: ["/work/ptop.png"] });
  const texts = partsOf(checked.messages).flatMap((part) => (part.type === "text" && part.text?.startsWith("[Image left out of this request: it was not") === true ? [part.text] : []));
  expect(texts).toEqual([brokenImageText(undefined, "image/jpeg"), brokenImageText("/work/ptop.png", "image/png")]);
  expect(brokenImageText("/work/ptop.png", "image/png")).toContain("not a complete image/png file when it was read (/work/ptop.png)");
  expect(checked.messages[1]).toBe(messages[1]);
  expect(checked.messages[4]).toBe(messages[4]);
  expect(images(checked.messages)).toHaveLength(1);
  expect(images(messages)).toHaveLength(3);
  const fine = [call("c1", "/work/ok.png"), result("c1", whole("image/webp"))];
  expect(dropBrokenImages(fine).messages).toBe(fine);
});

test("a budget is integers of at least 1, each target below its trigger", () => {
  expect(imageBudgetProblem(DEFAULT_IMAGE_BUDGET)).toBeUndefined();
  expect(imageBudgetProblem({ ...DEFAULT_IMAGE_BUDGET, targetBytes: DEFAULT_IMAGE_BUDGET.triggerBytes })).toContain("targetBytes");
  expect(imageBudgetProblem({ ...DEFAULT_IMAGE_BUDGET, targetCount: 200 })).toContain("targetCount (200) must be below triggerCount (100)");
  expect(imageBudgetProblem({ ...DEFAULT_IMAGE_BUDGET, triggerCount: 0.5 })).toContain("triggerCount must be an integer");
});

// Through the runtime, with the scripted model: a tool that returns frames, and what the model is sent after it.

/** `frames`: as many small images as `count`, from the folder `path`. */
const frames = defineTool({
  name: "frames",
  description: "Returns rendered frames",
  parameters: Type.Object({ path: Type.String(), count: Type.Number() }),
  execute: async (args) => ({
    output: [{ type: "text", text: `${args.count} frames` }, ...Array.from({ length: args.count }, () => whole())],
  }),
}) as unknown as DurableTool;

/** A worker whose agent `designer` has `frames` (and names `extensions`), recording every model request. */
async function framesWorker(options: { requestImages?: ImageBudget; extensions?: DurableExtension[] } = {}) {
  const file = databaseFile();
  cleanup.push(() => file.dispose());
  const requests: ModelRequest[] = [];
  const worker = await openWorker(file.path, {
    agents: [{ name: "designer", model: "faux/scripted", tools: ["frames"], extensions: (options.extensions ?? []).map((extension) => extension.name) }],
    tools: { frames },
    providers: [scriptedProvider({ onRequest: (request) => void requests.push(structuredClone(request)) })],
    runtime: {
      ...(options.requestImages !== undefined && { requestImages: options.requestImages }),
      extension: (name) => options.extensions?.find((extension) => extension.name === name),
    },
  });
  cleanup.push(() => worker.close());
  return { worker, requests };
}

const ask = (count: number) => `call: frames {"path":"/jobs/cal/frames","count":${count}}`;

test("by default every conversation's request carries the newest images within 100, the older ones a text naming the call's path; the next request the same cut from the stored images, now seen", async () => {
  const { worker, requests } = await framesWorker();
  const conversation = await worker.conversation();
  const count = DEFAULT_IMAGE_BUDGET.triggerCount + 1;
  const left = count - DEFAULT_IMAGE_BUDGET.targetCount;

  await worker.dispatch("r1", ask(count), conversation);
  expect(await worker.result("r1")).toMatchObject({ kind: "completed" });
  // The request right after the tool's result: the model had not answered after the frames yet.
  expect(images(requests.at(-1)?.messages ?? [])).toHaveLength(DEFAULT_IMAGE_BUDGET.targetCount);
  expect(omitted(requests.at(-1)?.messages ?? [])).toEqual(Array.from({ length: left }, () => omittedImageText("/jobs/cal/frames", false)));

  await worker.dispatch("r2", "and now?", conversation);
  await worker.result("r2");
  expect(images(requests.at(-1)?.messages ?? [])).toHaveLength(DEFAULT_IMAGE_BUDGET.targetCount);
  expect(omitted(requests.at(-1)?.messages ?? [])).toEqual(Array.from({ length: left }, () => omittedImageText("/jobs/cal/frames", true)));

  // The conversation selects the runtime's extension, after its agent's.
  const { harness } = await worker.runtime.opened(worker.ctx);
  const agent = await harness.snapshot(AgentDoc, durableId(conversation.conversationId) as ConversationId, toChord(worker.ctx));
  expect(agent?.extensions).toEqual(["pikit.agent.designer", REQUEST_IMAGES_EXTENSION]);
}, 30_000);

test("requestImages sets the budget: past 3 images, down to 1", async () => {
  const { worker, requests } = await framesWorker({ requestImages: { triggerBytes: 8 * MiB, targetBytes: 4 * MiB, triggerCount: 3, targetCount: 1 } });
  const conversation = await worker.conversation();

  await worker.dispatch("r1", ask(4), conversation);
  await worker.result("r1");

  expect(images(requests.at(-1)?.messages ?? [])).toHaveLength(1);
  expect(omitted(requests.at(-1)?.messages ?? [])).toHaveLength(3);
}, 30_000);

test("the budget applies after the agent's own extensions' hooks: images a beforeRequest hook adds are bounded too", async () => {
  // An extension of the agent's that puts five images in every request's first user message.
  const adds = defineExtension({
    name: "adds-images",
    hooks: [
      hook(GenerationTask, {
        beforeRequest: ({ messages }) => {
          const first = messages.findIndex((message) => message.role === "user");
          return {
            messages: messages.map((message, at) =>
              at === first && message.role === "user" ? { ...message, content: [{ type: "text" as const, text: "with images" }, ...Array.from({ length: 5 }, () => whole())] } : message,
            ),
          };
        },
      }),
    ],
  }) as DurableExtension;
  const { worker, requests } = await framesWorker({ requestImages: { triggerBytes: 8 * MiB, targetBytes: 4 * MiB, triggerCount: 3, targetCount: 1 }, extensions: [adds] });
  const conversation = await worker.conversation();

  await worker.dispatch("r1", "hello", conversation);
  await worker.result("r1");

  // The fourth passes the trigger and leaves one; the fifth is kept with it.
  expect(images(requests.at(-1)?.messages ?? [])).toHaveLength(2);
  expect(omitted(requests.at(-1)?.messages ?? [])).toEqual(Array.from({ length: 3 }, () => omittedImageText(undefined, false)));
}, 30_000);

/** `broken`: one read that ran while its file was still being written (cut short), and one whole image. */
const broken = defineTool({
  name: "broken",
  description: "Returns a cut-short PNG and a whole one",
  parameters: Type.Object({ path: Type.String() }),
  execute: async () => ({ output: [{ type: "text", text: "Read image file [image/png]" }, cut("image/png", 80), whole()] }),
}) as unknown as DurableTool;

test("a broken image is left out of every request of the conversation, a text naming its file, the whole one sent; the stored history keeps it", async () => {
  const file = databaseFile();
  cleanup.push(() => file.dispose());
  const requests: ModelRequest[] = [];
  const worker = await openWorker(file.path, {
    agents: [{ name: "designer", model: "faux/scripted", tools: ["broken"] }],
    tools: { broken },
    providers: [scriptedProvider({ onRequest: (request) => void requests.push(structuredClone(request)) })],
  });
  cleanup.push(() => worker.close());
  const conversation = await worker.conversation();

  await worker.dispatch("r1", 'call: broken {"path":"/work/ptop.png"}', conversation);
  expect(await worker.result("r1")).toMatchObject({ kind: "completed" });
  await worker.dispatch("r2", "retoma la tarea", conversation);
  expect(await worker.result("r2")).toMatchObject({ kind: "completed" });

  const text = brokenImageText("/work/ptop.png", "image/png");
  for (const request of requests.slice(-2)) {
    expect(images(request.messages).map((part) => (part as ImageContent).data)).toEqual([WHOLE["image/png"]]);
    expect(partsOf(request.messages).filter((part) => part.text === text)).toHaveLength(1);
  }
  // The stored transcript still holds the image as the tool gave it.
  const transcript = (await createObserver(() => worker.runtime).transcript(conversation.conversationId, { limit: 500 }, worker.ctx))?.items ?? [];
  expect(images(transcript.flatMap((entry) => entry.messages as { role: string; content: unknown }[])).map((part) => (part as ImageContent).data)).toEqual([WHOLE["image/png"].slice(0, 80), WHOLE["image/png"]]);
}, 30_000);

test("a budget whose target is not below its trigger refuses the runtime", async () => {
  const file = databaseFile();
  cleanup.push(() => file.dispose());
  const opening = openWorker(file.path, { runtime: { requestImages: { ...DEFAULT_IMAGE_BUDGET, targetCount: 100 } } });
  expect(opening).rejects.toThrow("agent.runtime: requestImages: targetCount (100) must be below triggerCount (100)");
});

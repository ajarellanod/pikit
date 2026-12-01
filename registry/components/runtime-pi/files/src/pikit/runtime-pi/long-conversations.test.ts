/**
 * Long conversations through runtime-pi in a real App (README, "Long conversations"), with the scripted model:
 * - `requestImages`: a tool returning more images than the bound, and what the model is sent next, by default and
 *   configured (every agent's, naming no extension); a target not below its trigger refuses the start;
 * - `compaction.maxContextTokens`: a conversation on a 1M-token model compacting once its context passes the bound,
 *   and the same conversation without it not compacting; a bound that leaves no room refuses the start.
 * They are copied with the component and keep running in your project.
 */

import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AppEvents, defineApp, defineComponent, silentLogger } from "@pikit/core";
import { type AgentRuntime, type AgentTool, type ConversationRef, defineAgent } from "@pikit/contracts";
import { isSummaryRequest, type ModelRequest, scriptedProvider, sqliteStorage, WHOLE_IMAGES } from "@pikit/pi-adapter/testing";
import { defineTool } from "@pikit/pi-adapter/tools";
import Type from "typebox";
import { createRuntimePi } from "./index.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

function databaseFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "pikit-runtime-pi-long-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "pikit.db");
}

/** `frames`: as many small images as `count`, from the folder `path`. */
const frames = defineTool({
  name: "frames",
  description: "Returns rendered frames",
  parameters: Type.Object({ path: Type.String(), count: Type.Number() }),
  execute: async (args: { path: string; count: number }) => ({
    output: [{ type: "text" as const, text: `${args.count} frames` }, ...Array.from({ length: args.count }, () => ({ type: "image" as const, data: WHOLE_IMAGES["image/png"], mimeType: "image/png" }))],
  }),
}) as unknown as AgentTool;

/**
 * An App with runtime-pi (`config` its config, pi-durable's `settings` for the test), the agent `assistant` on the
 * scripted model (`contextWindow` its window) with `frames`, recording every model request; `ask` dispatches and
 * waits for the run's result.
 */
async function start(config: Record<string, unknown> = {}, options: { contextWindow?: number; settings?: Parameters<typeof createRuntimePi>[0] } = {}) {
  const requests: ModelRequest[] = [];
  const results: (AppEvents["agent.settled"] | AppEvents["agent.failed"])[] = [];
  let reached: { runtime: AgentRuntime; create: () => Promise<string> } | undefined;
  const provider = scriptedProvider({ ...(options.contextWindow !== undefined && { contextWindow: options.contextWindow }), onRequest: (request) => void requests.push(structuredClone(request)) });
  const project = defineComponent({
    name: "project-test",
    setup(pikit) {
      pikit.provideKeyed("model.provider", "faux", provider);
      pikit.provideKeyed("agent.tool", "frames", frames);
      pikit.provideKeyed("agent.definition", "assistant", defineAgent({ name: "assistant", model: "faux/scripted", tools: ["frames"] }));
    },
  });
  const observer = defineComponent({
    name: "observer",
    setup(pikit) {
      const runtime = pikit.use("agent.runtime");
      const conversations = pikit.use("agent.conversations");
      pikit.on("agent.settled", (result) => void results.push(result));
      pikit.on("agent.failed", (result) => void results.push(result));
      return { start: (ctx) => void (reached = { runtime: runtime.get(), create: () => conversations.get().create(ctx) }) };
    },
  });
  const app = await defineApp({
    components: [sqliteStorage(databaseFile()), project, createRuntimePi(options.settings), observer],
    config: { "runtime-pi": config },
    logger: silentLogger,
  }).create();
  await app.start();
  cleanup.push(() => app.stop());
  const live = () => {
    if (reached === undefined) throw new Error("the observer has not started");
    return reached;
  };
  return {
    requests,
    conversation: async (key: string): Promise<ConversationRef> => ({ key, agent: "assistant", conversationId: await live().create() }),
    async ask(conversation: ConversationRef, requestId: string, prompt: string) {
      await live().runtime.dispatch({ requestId, conversation, prompt }, app.context());
      const deadline = Date.now() + 10_000;
      for (;;) {
        const result = results.find((r) => r.requestId === requestId);
        if (result !== undefined) return result;
        if (Date.now() > deadline) throw new Error(`timed out waiting for the result of ${requestId}`);
        await Bun.sleep(5);
      }
    },
  };
}

/** Why `start` failed (its cause's message), or "started". */
async function refusal(starting: Promise<unknown>): Promise<string> {
  return starting.then(
    () => "started",
    (error: unknown) => (error instanceof Error ? String(error.cause instanceof Error ? error.cause.message : error.message) : String(error)),
  );
}

/** What a request carried: its images, and the texts that stand for the ones left out. */
function carried(request: ModelRequest | undefined) {
  const parts = (request?.messages ?? []).flatMap((m) => (m.role !== "assistant" && Array.isArray(m.content) ? (m.content as { type: string; text?: string }[]) : []));
  return { images: parts.filter((p) => p.type === "image").length, omitted: parts.filter((p) => p.type === "text" && p.text?.includes("left out of this request") === true).map((p) => p.text) };
}

const ask = (count: number) => `call: frames {"path":"/jobs/cal/frames","count":${count}}`;

test("by default every agent's model request carries the newest 80 images once past 100, the older ones a text naming the call's path; the next message the same cut", async () => {
  const s = await start();
  const conversation = await s.conversation("test:frames");

  expect((await s.ask(conversation, "r1", ask(101))).kind).toBe("completed");
  // The request right after the tool's result: the model had not answered after the frames yet.
  const first = carried(s.requests.at(-1));
  expect(first.images).toBe(80);
  expect(first.omitted).toHaveLength(21);
  expect(first.omitted[0]).toBe("[Image left out of this request to keep it small: /jobs/cal/frames. You have not seen it: newer images filled the room. If you need it, read it again on its own.]");

  expect((await s.ask(conversation, "r2", "and now?")).kind).toBe("completed");
  const next = carried(s.requests.at(-1));
  expect(next.images).toBe(80);
  expect(next.omitted).toHaveLength(21);
  expect(next.omitted[0]).toStartWith("[Earlier image left out of this request to keep it small: /jobs/cal/frames. You saw it before");
}, 30_000);

test("requestImages (config) sets the bounds: past 10 images, down to 4", async () => {
  const s = await start({ requestImages: { triggerCount: 10, targetCount: 4 } });
  const conversation = await s.conversation("test:configured");

  await s.ask(conversation, "r1", ask(12));

  expect(carried(s.requests.at(-1))).toMatchObject({ images: 5 });
  expect(carried(s.requests.at(-1)).omitted).toHaveLength(7);
}, 30_000);

test("it refuses to start when a requestImages target is not below its trigger", async () => {
  expect(await refusal(start({ requestImages: { triggerBytes: 1_000, targetBytes: 1_000 } }))).toContain("requestImages: targetBytes (1000) must be below triggerBytes (1000)");
});

// compaction.maxContextTokens: the scripted model with a 1M-token window. Each message is ~10k tokens, and its answer
// repeats it: an exchange adds ~20k. No background compaction (pi-durable's `backgroundTokens: 0`, through the
// test's settings), so a compaction comes exactly when the context passes 60,000 - 16,384 (pi-durable's reserve).

const BIG = "x".repeat(40_000);

async function exchanges(config: Record<string, unknown>, count: number): Promise<number[]> {
  const s = await start(config, { contextWindow: 1_000_000, settings: { settings: { compaction: { backgroundTokens: 0 } } } });
  const conversation = await s.conversation("test:long");
  const summaries: number[] = [];
  for (let at = 1; at <= count; at++) {
    expect(await s.ask(conversation, `r${at}`, `r${at} ${BIG}`)).toMatchObject({ kind: "completed", text: `answer: r${at} ${BIG}` });
    summaries.push(s.requests.filter(isSummaryRequest).length);
  }
  return summaries;
}

test("compaction.maxContextTokens: a conversation on a 1M-token model compacts once its context passes the bound", async () => {
  // ~10k, ~30k, then ~50k tokens: the third request waits for a compaction.
  expect(await exchanges({ compaction: { maxContextTokens: 60_000 } }, 3)).toEqual([0, 0, 1]);
}, 30_000);

test("without compaction.maxContextTokens the same conversation does not compact: its 1M-token window is far", async () => {
  expect(await exchanges({}, 4)).toEqual([0, 0, 0, 0]);
}, 30_000);

test("it refuses to start when compaction.maxContextTokens leaves no room for pi-durable's reserve and what it keeps verbatim", async () => {
  expect(await refusal(start({ compaction: { maxContextTokens: 30_000 } }))).toContain("maxContextTokens must be an integer above reserveTokens + keepRecentTokens (16384 + 20000 = 36384)");
});

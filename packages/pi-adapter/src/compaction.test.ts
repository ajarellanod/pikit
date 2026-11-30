/**
 * `maxContextTokens` (`compaction.ts`): the overrides it derives (a model of a larger window compacts as if its
 * window were `maxContextTokens`, its own override's `reserveTokens` kept in the sum, a smaller model left alone), its
 * check, and through the runtime: a conversation on a 1M-token model compacting once its context passes the bound,
 * the same conversation without it not compacting, and a model the providers list after the runtime was made.
 */

import { afterEach, expect, test } from "bun:test";
import { DEFAULT_COMPACTION_POLICY } from "@earendil-works/pi-durable";
import { createModels } from "@earendil-works/pi-ai/models";
import { compactionWithin, maxContextTokensProblem } from "./compaction.ts";
import type { DurableRuntimeOptions } from "./runtime.ts";
import { databaseFile, openWorker } from "./test-support.ts";
import { isSummaryRequest, type ModelRequest, scriptedProvider } from "./testing/script.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

const RESERVE = DEFAULT_COMPACTION_POLICY.reserveTokens;

test("each model of a window above the bound compacts as if its window were the bound; a smaller one is left as it is", () => {
  const models = [
    { provider: "anthropic", id: "claude-opus-5-5", contextWindow: 1_000_000 },
    // A provider-failover chain is a model of its first model's window; an account one of its provider's.
    { provider: "failover", id: "main", contextWindow: 1_000_000 },
    { provider: "openai", id: "small", contextWindow: 128_000 },
    { provider: "openai", id: "exact", contextWindow: 200_000 },
  ];

  expect(compactionWithin(undefined, 200_000, models)).toEqual({
    modelOverrides: {
      "anthropic/claude-opus-5-5": { reserveTokens: 1_000_000 - 200_000 + RESERVE },
      "failover/main": { reserveTokens: 1_000_000 - 200_000 + RESERVE },
    },
  });
});

test("the reserve kept in the sum is the model's own override's, else the general one; the other fields and overrides stay", () => {
  const models = [
    { provider: "anthropic", id: "claude-opus-5-5", contextWindow: 1_000_000 },
    { provider: "google", id: "gemini", contextWindow: 2_000_000 },
  ];
  const given = {
    reserveTokens: 20_000,
    keepRecentTokens: 30_000,
    modelOverrides: { "anthropic/claude-opus-5-5": { reserveTokens: 50_000, backgroundTokens: 0 }, "local/small": { keepRecentTokens: 1_000 } },
  };

  expect(compactionWithin(given, 200_000, models)).toEqual({
    reserveTokens: 20_000,
    keepRecentTokens: 30_000,
    modelOverrides: {
      "anthropic/claude-opus-5-5": { reserveTokens: 1_000_000 - 200_000 + 50_000, backgroundTokens: 0 },
      "google/gemini": { reserveTokens: 2_000_000 - 200_000 + 20_000 },
      "local/small": { keepRecentTokens: 1_000 },
    },
  });
});

test("the bound must leave room for the reserve and what is kept verbatim", () => {
  const floor = DEFAULT_COMPACTION_POLICY.reserveTokens + DEFAULT_COMPACTION_POLICY.keepRecentTokens;
  expect(maxContextTokensProblem(floor + 1, undefined)).toBeUndefined();
  expect(maxContextTokensProblem(floor, undefined)).toContain(`above reserveTokens + keepRecentTokens (${RESERVE} + ${DEFAULT_COMPACTION_POLICY.keepRecentTokens}`);
  expect(maxContextTokensProblem(100_000, { reserveTokens: 60_000, keepRecentTokens: 40_000 })).toContain("got 100000");
  expect(maxContextTokensProblem(150_000.5, undefined)).toContain("must be an integer");
});

// Through the runtime: the scripted model with a 1M-token window. Each message is ~10k tokens, and its answer
// repeats it: an exchange adds ~20k. No background compaction (`backgroundTokens: 0`), so a compaction comes exactly
// when the context passes `maxContextTokens - reserveTokens`: 60,000 - 16,384 = 43,616 tokens.

const BIG = "x".repeat(40_000);

async function bigWorker(runtime: Partial<DurableRuntimeOptions>, providers?: "late") {
  const file = databaseFile();
  cleanup.push(() => file.dispose());
  const requests: ModelRequest[] = [];
  const big = scriptedProvider({ id: "big", contextWindow: 1_000_000, onRequest: (request) => void requests.push(request) });
  const models = createModels();
  if (providers !== "late") models.setProvider(big);
  const worker = await openWorker(file.path, {
    agents: [{ name: "reader", model: "big/scripted" }],
    runtime: { models, settings: { compaction: { backgroundTokens: 0 } }, ...runtime },
  });
  cleanup.push(() => worker.close());
  // A provider set once the Harness is open: its models are bounded all the same (the overrides are read live).
  if (providers === "late") {
    await worker.runtime.inspect(worker.ctx);
    models.setProvider(big);
  }
  const conversation = await worker.conversation();
  const exchange = async (requestId: string) => {
    await worker.dispatch(requestId, `${requestId} ${BIG}`, conversation);
    expect(await worker.result(requestId)).toMatchObject({ kind: "completed", text: `answer: ${requestId} ${BIG}` });
    return requests.filter(isSummaryRequest).length;
  };
  return { exchange, requests };
}

test("with maxContextTokens, a conversation on a 1M-token model compacts once its context passes the bound, and goes on from the summary", async () => {
  const { exchange, requests } = await bigWorker({ maxContextTokens: 60_000 });

  // ~10k, then ~30k tokens: under 43,616.
  expect(await exchange("r1")).toBe(0);
  expect(await exchange("r2")).toBe(0);
  // ~50k: the request waits for a compaction, then goes with the summary in place of the older messages.
  expect(await exchange("r3")).toBe(1);
  const after = requests.filter((request) => !isSummaryRequest(request)).at(-1);
  const texts = (after?.messages ?? []).flatMap((message) => (message.role === "user" && typeof message.content !== "string" ? message.content : message.role === "user" ? [{ type: "text", text: message.content }] : []));
  expect(texts.some((part) => part.type === "text" && part.text.includes("compacted into the following summary"))).toBe(true);
}, 30_000);

test("without maxContextTokens, the same conversation does not compact: the 1M-token window is far", async () => {
  const { exchange } = await bigWorker({});

  expect(await exchange("r1")).toBe(0);
  expect(await exchange("r2")).toBe(0);
  expect(await exchange("r3")).toBe(0);
  expect(await exchange("r4")).toBe(0);
}, 30_000);

test("a model the providers list only after pi-durable opened is bounded too", async () => {
  const { exchange } = await bigWorker({ maxContextTokens: 60_000 }, "late");

  expect(await exchange("r1")).toBe(0);
  expect(await exchange("r2")).toBe(0);
  expect(await exchange("r3")).toBe(1);
}, 30_000);

test("a bound that leaves no room refuses the runtime", async () => {
  const file = databaseFile();
  cleanup.push(() => file.dispose());
  expect(openWorker(file.path, { runtime: { maxContextTokens: 30_000 } })).rejects.toThrow("agent.runtime: maxContextTokens must be an integer above reserveTokens + keepRecentTokens");
});

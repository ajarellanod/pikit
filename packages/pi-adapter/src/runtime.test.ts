/**
 * The durable runtime (`runtime.ts`) on pi-durable over `storage.sql` (a SQLite file, as
 * storage-sqlite provides it), with pi-ai 1.0's faux provider: the old runtime's scenarios
 * (adapter.test.ts) as consumers see them, through `dispatch`, `abort`, `resume` and the `agent.*`
 * events.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { BACKGROUND_CONTEXT, createContextKey, defineApp, defineComponent, silentLogger, withCancel, withContextValue } from "@pikit/core";
import { CONVERSATION, defineAgent } from "@pikit/contracts";
import { createModels } from "@earendil-works/pi-ai/models";
import { createDurableRuntime } from "./runtime.ts";
import { databaseFile, holdTool, type ModelRequest, openWorker, releasableHold, scriptedAgent, scriptedProvider, type Worker } from "./test-support.ts";
import { WHOLE_IMAGES } from "./testing/images.ts";
import { openSqliteDatabase } from "./testing/sqlite.ts";

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

/** A worker over a fresh database file, closed after the test. */
async function worker(options: Parameters<typeof openWorker>[1] = {}): Promise<Worker & { path: string }> {
  const file = databaseFile();
  cleanup.push(file.dispose);
  const w = await openWorker(file.path, options);
  cleanup.push(() => w.close());
  return { ...w, path: file.path };
}

describe("answers", () => {
  test("an idle conversation starts a run: agent.dispatched, agent.started, then agent.settled with the run's messages", async () => {
    const w = await worker();
    const conversation = await w.conversation();

    expect(await w.dispatch("r1", "hello", conversation)).toEqual({ kind: "started", requestId: "r1" });
    const result = await w.result("r1");

    expect([result.kind, result.text, result.requestIds]).toEqual(["completed", "answer: hello", ["r1"]]);
    expect(result.conversation).toEqual(conversation);
    expect(result.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(w.events.map((e) => e.name)).toEqual(["agent.dispatched", "agent.started", "agent.settled"]);
    expect(w.events[1]?.payload).toEqual({ conversation, requestId: "r1", resumed: false });
  });

  test("a second message: its result carries only its own run", async () => {
    const w = await worker();
    const conversation = await w.conversation();
    await w.dispatch("r1", "one", conversation);
    await w.result("r1");
    await w.dispatch("r2", "two", conversation);

    const second = await w.result("r2");

    expect(second.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(second.messages[0]).toMatchObject({ role: "user", content: "two" });
    expect(second.text).toBe("answer: two");
  });

  test("a message with images: the model's request has them after the prompt, as pi-ai's ImageContent, and the run's user message keeps them", async () => {
    const requests: ModelRequest[] = [];
    const w = await worker({ providers: [scriptedProvider({ onRequest: (request) => void requests.push(structuredClone(request)) })] });
    const conversation = await w.conversation();
    const images = [
      { mimeType: "image/png", data: WHOLE_IMAGES["image/png"] },
      { mimeType: "image/jpeg", data: WHOLE_IMAGES["image/jpeg"] },
    ];

    await w.runtime.dispatch({ requestId: "r1", conversation, prompt: "what is in these?", images }, w.ctx);
    const result = await w.result("r1");

    const user = requests[0]?.messages.find((message) => message.role === "user");
    expect(user?.content).toEqual([
      { type: "text", text: "what is in these?" },
      { type: "image", mimeType: "image/png", data: WHOLE_IMAGES["image/png"] },
      { type: "image", mimeType: "image/jpeg", data: WHOLE_IMAGES["image/jpeg"] },
    ]);
    expect(result.text).toBe("answer: what is in these?");
    expect(result.messages[0]).toMatchObject({ role: "user", content: user?.content });
    // Without images the prompt stays a string, as before.
    await w.dispatch("r2", "and now?", conversation);
    await w.result("r2");
    expect(requests.at(-1)?.messages.findLast((message) => message.role === "user")?.content).toBe("and now?");
  });

  test("a run with a tool: the tool call, its result and the answer", async () => {
    const hold = releasableHold();
    const w = await worker({ agents: [scriptedAgent([hold.tool as never])] });
    const conversation = await w.conversation();
    hold.release();

    await w.dispatch("r1", "hold", conversation);
    const result = await w.result("r1");

    expect(result.messages.map((message) => message.role)).toEqual(["user", "assistant", "toolResult", "assistant"]);
    expect(result.text).toBe("answer: hold");
  });

  test("an unknown agent or conversation rejects the dispatch", async () => {
    const w = await worker();
    const conversation = await w.conversation();

    await expect(w.dispatch("r1", "hi", { ...conversation, agent: "nobody" })).rejects.toThrow('no agent.definition "nobody"');
    await expect(w.dispatch("r1", "hi", { ...conversation, conversationId: "999" })).rejects.toThrow("no pi-durable conversation 999");
    await expect(w.dispatch("r1", "hi", { ...conversation, conversationId: "not-a-number" })).rejects.toThrow("not a pi-durable conversation id");
  });

  test("each agent runs on the provider its model names", async () => {
    const support = defineAgent({ name: "support", model: "faux/scripted" });
    const sales = defineAgent({ name: "sales", model: "other/scripted" });
    const w = await worker({ agents: [support, sales], providers: [scriptedProvider(), scriptedProvider({ id: "other" })] });

    await w.dispatch("r1", "hi", await w.conversation("support"));
    await w.dispatch("r2", "hi", await w.conversation("sales"));

    const providerOf = async (requestId: string) =>
      (await w.result(requestId)).messages.flatMap((message) => (message.role === "assistant" ? [(message as { provider: string }).provider] : []));
    expect(await providerOf("r1")).toEqual(["faux"]);
    expect(await providerOf("r2")).toEqual(["other"]);
  });

  test("agent.started comes before the run's result, even when agent.dispatched is slow to listen", async () => {
    const order: string[] = [];
    const observer = defineComponent({
      name: "order",
      setup(pikit) {
        pikit.on("agent.dispatched", async () => {
          await new Promise((resolve) => setTimeout(resolve, 30));
          order.push("dispatched");
        });
        pikit.on("agent.started", () => void order.push("started"));
        pikit.on("agent.settled", () => void order.push("settled"));
      },
    });
    const app = await defineApp({ components: [observer], logger: silentLogger }).create();
    const file = databaseFile();
    cleanup.push(file.dispose);
    const sqlite = openSqliteDatabase(file.path);
    const models = createModels();
    models.setProvider(scriptedProvider());
    const agent = scriptedAgent();
    const runtime = createDurableRuntime({
      db: sqlite.database,
      agent: (name) => (name === agent.name ? agent : undefined),
      models,
      events: app.context(),
    });
    cleanup.push(async () => {
      await runtime.close(app.context());
      await sqlite.close();
    });
    const conversationId = await runtime.createConversation(app.context());

    await runtime.dispatch({ requestId: "r1", conversation: { key: "test:order", agent: agent.name, conversationId }, prompt: "hello" }, app.context());
    for (let i = 0; i < 100 && !order.includes("settled"); i++) await Bun.sleep(5);

    expect(order).toEqual(["dispatched", "started", "settled"]);
  });
});

describe("busy conversations", () => {
  test("a message to a busy conversation is queued; it gets a run of its own once the run in progress ends", async () => {
    const hold = releasableHold();
    const w = await worker({ agents: [scriptedAgent([hold.tool as never])] });
    const conversation = await w.conversation();
    await w.dispatch("r1", "hold", conversation);
    await hold.started;

    expect(await w.dispatch("r2", "change course", conversation)).toEqual({ kind: "queued", requestId: "r2" });
    expect(w.runtime.holds(conversation)).toBe(true);
    hold.release();

    const first = await w.result("r1");
    expect([first.kind, first.text, first.requestIds]).toEqual(["completed", "answer: hold", ["r1"]]);
    expect(await w.started("r2")).toEqual({ conversation, requestId: "r2", resumed: false });
    const second = await w.result("r2");
    expect([second.kind, second.text, second.requestIds]).toEqual(["completed", "answer: change course", ["r2"]]);
    expect(await w.runtime.whenIdle(w.ctx)).toBe(true);
    expect(w.runtime.holds(conversation)).toBe(false);
  });

  test("messages queued while a run goes are taken together by the next run: one agent.started, one result for them all", async () => {
    const hold = releasableHold();
    const w = await worker({ agents: [scriptedAgent([hold.tool as never])] });
    const conversation = await w.conversation();
    await w.dispatch("r1", "hold", conversation);
    await hold.started;

    expect(await w.dispatch("r2", "change course", conversation)).toEqual({ kind: "queued", requestId: "r2" });
    expect(await w.dispatch("r3", "and hurry", conversation)).toEqual({ kind: "queued", requestId: "r3" });
    hold.release();

    expect((await w.result("r1")).requestIds).toEqual(["r1"]);
    const next = await w.result("r2");
    expect([next.kind, next.text, next.requestIds]).toEqual(["completed", "answer: and hurry", ["r2", "r3"]]);
    // Its transcript starts at the first of its inputs: both messages, then the answer.
    expect(next.messages.map((message) => message.role)).toEqual(["user", "user", "assistant"]);
    expect(await w.runtime.whenIdle(w.ctx)).toBe(true);
    expect(w.events.filter((e) => e.name === "agent.started").map((e) => (e.payload as { requestId: string }).requestId)).toEqual(["r1", "r2"]);
    expect(w.results().map((r) => r.requestId)).toEqual(["r1", "r2"]);
    expect(await w.dispatch("r3", "and hurry", conversation)).toEqual({ kind: "duplicate", requestId: "r3" });
  });

  test("a repeated requestId is a duplicate: settled, running, queued, and concurrent", async () => {
    const hold = releasableHold();
    const w = await worker({ agents: [scriptedAgent([hold.tool as never])] });
    const settled = await w.conversation();
    await w.dispatch("r1", "hello", settled);
    await w.result("r1");
    expect(await w.dispatch("r1", "hello", settled)).toEqual({ kind: "duplicate", requestId: "r1" });

    const busy = await w.conversation();
    await w.dispatch("r2", "hold", busy);
    await hold.started;
    expect(await w.dispatch("r2", "hold", busy)).toEqual({ kind: "duplicate", requestId: "r2" });
    await w.dispatch("r3", "change course", busy);
    expect(await w.dispatch("r3", "change course", busy)).toEqual({ kind: "duplicate", requestId: "r3" });
    hold.release();
    await w.result("r3");

    const concurrent = await w.conversation();
    const kinds = (await Promise.all([w.dispatch("r4", "hello", concurrent), w.dispatch("r4", "hello", concurrent)])).map((a) => a.kind).sort();
    expect(kinds).toEqual(["duplicate", "started"]);
    await w.result("r4");
    await w.runtime.whenIdle(w.ctx);
    expect(w.events.filter((e) => e.name === "agent.started" && e.payload.requestId === "r4")).toHaveLength(1);
    expect(w.results().map((r) => r.requestId)).toEqual(["r1", "r2", "r3", "r4"]);
  });

  test("a message queued behind a run that fails gets a run of its own, and its answer", async () => {
    let requests = 0;
    let release!: () => void;
    const released = new Promise<string>((resolve) => (release = () => resolve("scripted failure")));
    const fail = () => (requests === 1 ? released : undefined);
    const w = await worker({ providers: [scriptedProvider({ onRequest: () => void requests++, fail })] });
    const conversation = await w.conversation();

    await w.dispatch("r1", "hello", conversation);
    while (requests === 0) await Bun.sleep(1);
    expect(await w.dispatch("r2", "are you there?", conversation)).toEqual({ kind: "queued", requestId: "r2" });
    release();

    const failed = await w.result("r1");
    expect([failed.kind, failed.requestIds, failed.error]).toEqual(["failed", ["r1"], { code: "model_error", message: "scripted failure" }]);
    expect(await w.started("r2")).toEqual({ conversation, requestId: "r2", resumed: false });
    const answered = await w.result("r2");
    expect([answered.kind, answered.text]).toEqual(["completed", "answer: are you there?"]);
    expect(requests).toBe(2);
  });
});

describe("abort", () => {
  test("abort() stops the run; a message queued in it is withdrawn and stays a duplicate", async () => {
    const hold = releasableHold();
    const w = await worker({ agents: [scriptedAgent([hold.tool as never])] });
    const conversation = await w.conversation();
    await w.dispatch("r1", "hold", conversation);
    await hold.started;
    await w.dispatch("r2", "change course", conversation);

    await w.runtime.abort(conversation, w.ctx);

    const aborted = await w.result("r1");
    expect([aborted.kind, aborted.requestIds]).toEqual(["aborted", ["r1"]]);
    expect(await w.dispatch("r2", "change course", conversation)).toEqual({ kind: "duplicate", requestId: "r2" });
    expect((await w.dispatch("r3", "hello", conversation)).kind).toBe("started");
    expect((await w.result("r3")).text).toBe("answer: hello");
    // The withdrawn request never ran: no event of its own.
    expect(w.results().map((r) => r.requestId)).toEqual(["r1", "r3"]);
  });
});

describe("contexts", () => {
  test("a tool sees its conversation and a cancelled caller does not stop the run; abort() signals the tool", async () => {
    const TENANT = createContextKey<string>("tenant");
    let seen!: (context: import("@earendil-works/chord/context").Context) => void;
    const inTool = new Promise<import("@earendil-works/chord/context").Context>((resolve) => (seen = resolve));
    const hold = holdTool(
      (context) =>
        new Promise<string>((_, reject) => {
          seen(context);
          context.abortSignal?.addEventListener("abort", () => reject(context.abortSignal?.reason), { once: true });
        }),
    );
    const w = await worker({ agents: [scriptedAgent([hold as never])] });
    const conversation = await w.conversation();
    const { context, cancel } = withCancel(withContextValue(TENANT, "acme", BACKGROUND_CONTEXT));

    await w.dispatch("r1", "hold", conversation, w.app.context(context));
    const toolContext = await inTool;
    expect(toolContext.value(CONVERSATION)).toEqual(conversation);
    cancel();
    expect(toolContext.abortSignal?.aborted).toBe(false);

    await w.runtime.abort(conversation, w.ctx);

    expect(toolContext.abortSignal?.aborted).toBe(true);
    expect((await w.result("r1")).kind).toBe("aborted");
  });

  test("a run sees its conversation's channel: the first ref's, also for a ref without one or with another, in prepare, and after a restart", async () => {
    const seen: (string | undefined)[] = [];
    const prepared: (string | undefined)[] = [];
    const probe = holdTool(async (context) => {
      seen.push(context.value(CONVERSATION)?.channel);
      return "seen";
    });
    const agent = defineAgent({
      ...scriptedAgent([probe as never]),
      prepare: (_state, ctx) => {
        prepared.push(ctx.conversation.channel);
        return {};
      },
    });
    const w = await worker({ agents: [agent] });
    const conversation = await w.conversation();

    await w.dispatch("r1", "hold", { ...conversation, channel: "telegram" });
    expect((await w.result("r1")).kind).toBe("completed");
    // A ref without a channel (an operator's action), or with another, gets the recorded one.
    await w.dispatch("r2", "hold", conversation);
    expect((await w.started("r2")).conversation.channel).toBe("telegram");
    await w.result("r2");
    await w.dispatch("r3", "hold", { ...conversation, channel: "dashboard" });
    await w.result("r3");
    await w.close();

    const again = await openWorker(w.path, { agents: [agent] });
    cleanup.push(() => again.close());
    await again.dispatch("r4", "hold", conversation);
    await again.result("r4");

    expect(seen).toEqual(["telegram", "telegram", "telegram", "telegram"]);
    expect(new Set(prepared)).toEqual(new Set(["telegram"]));
  });

  test("a run sees its conversation's space: recorded with its channel, kept for a ref without one or with another, and after a restart; none when the first ref had none", async () => {
    const seen: (string | undefined)[] = [];
    const prepared: (string | undefined)[] = [];
    const probe = holdTool(async (context) => {
      seen.push(context.value(CONVERSATION)?.space);
      return "seen";
    });
    const agent = defineAgent({
      ...scriptedAgent([probe as never]),
      prepare: (_state, ctx) => {
        prepared.push(ctx.conversation.space);
        return {};
      },
    });
    const w = await worker({ agents: [agent] });
    const spaced = await w.conversation();
    const plain = await w.conversation();

    await w.dispatch("r1", "hold", { ...spaced, channel: "googlechat", space: "googlechat:spaces/A" });
    await w.result("r1");
    await w.dispatch("r2", "hold", spaced);
    expect((await w.started("r2")).conversation.space).toBe("googlechat:spaces/A");
    await w.result("r2");
    await w.dispatch("r3", "hold", { ...spaced, channel: "dashboard", space: "elsewhere" });
    await w.result("r3");
    // Recorded with its channel and no space: a later ref's space changes nothing.
    await w.dispatch("p1", "hold", { ...plain, channel: "telegram" });
    await w.result("p1");
    await w.dispatch("p2", "hold", { ...plain, channel: "telegram", space: "late" });
    await w.result("p2");
    await w.close();

    const again = await openWorker(w.path, { agents: [agent] });
    cleanup.push(() => again.close());
    await again.dispatch("r4", "hold", spaced);
    await again.result("r4");

    expect(seen).toEqual(["googlechat:spaces/A", "googlechat:spaces/A", "googlechat:spaces/A", undefined, undefined, "googlechat:spaces/A"]);
    expect(new Set(prepared)).toEqual(new Set(["googlechat:spaces/A", undefined]));
  });
});

describe("conversation refs", () => {
  test("only the refsKept most recently used refs are kept; a dropped one is read back from its document, the same, channel included", async () => {
    // A tool that records the conversation its run sees, and holds the first run until released.
    const seen: unknown[] = [];
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let started!: () => void;
    const holding = new Promise<void>((resolve) => (started = resolve));
    const probe = holdTool(async (context) => {
      seen.push(context.value(CONVERSATION));
      started();
      await released;
      return "seen";
    });
    const w = await worker({ agents: [scriptedAgent([probe as never])], runtime: { refsKept: 1 } });
    const a = await w.conversation();
    const b = await w.conversation();
    const telegram = { ...a, channel: "telegram" };
    await w.dispatch("r1", "hold", telegram);
    await holding;

    // b's admission and run take the one place: a's ref is dropped while a's run goes.
    await w.dispatch("r2", "hello", b);
    expect((await w.result("r2")).conversation).toEqual(b);
    release();

    // a's run ends, announced with a's ref read back from its document.
    expect((await w.result("r1")).conversation).toEqual(telegram);
    // Every reader after it: b's ref dropped in turn, and read back.
    expect(await w.runtime.submissions.get(b, "r2", w.ctx)).toMatchObject({ kind: "settled", conversation: b });
    expect(await w.runtime.submissions.get(a, "r1", w.ctx)).toMatchObject({ kind: "settled", conversation: telegram });
    expect(await w.runtime.submissions.get(b, "r2", w.ctx)).toMatchObject({ kind: "settled", conversation: b });
    // A ref without the channel, while a's is dropped: the run sees the recorded one, in its tools too.
    await w.dispatch("r3", "hold", a);
    expect((await w.result("r3")).conversation).toEqual(telegram);
    expect(seen).toEqual([telegram, telegram]);
    expect(w.results().map((result) => [result.requestId, result.conversation.conversationId])).toEqual([
      ["r2", b.conversationId],
      ["r1", a.conversationId],
      ["r3", a.conversationId],
    ]);
  });
});

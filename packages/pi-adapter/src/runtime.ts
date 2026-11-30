/**
 * `agent.runtime` and `agent.submissions` on pi-durable (@pikit/contracts' agent.ts, submissions.ts).
 * README.md, "The runtime" and "Submissions", has the mapping; in short:
 *
 * - **One `Harness` per storage**, opened at first use and owned by the runtime from then on; pi-durable
 *   allows one per storage and one process per storage. Opening it reconfigures the conversations that
 *   have live work and resumes the scheduler, so a run a dead worker left open continues (pi-durable's
 *   scheduler is global: it runs every conversation's work, not one conversation's).
 * - **`ConversationRef.conversationId` is the pi-durable conversation id** (a number, as a string).
 *   `createConversation` makes one (`conversations: "ownerless"`, a server's many conversations in one
 *   storage; `"root"`, the root conversation first, as in a per-chat Durable Object).
 * - **`dispatch`** submits the prompt (and its images after it, `inputOf`) as an `input` with the
 *   request id: a request id pi-durable already
 *   holds is `duplicate`; an input it queued in the inbox (a run is going) is `queued`; an input it placed
 *   at once is `started`. An input is a follow-up unless the request steers (`whenBusy: "steer"`).
 *   Follow-ups are placed all at once (`followUpMode: "all"`): the messages queued while a run goes start
 *   the next run together, whose `requestIds` lists them all and whose `agent.started` names the first.
 *   Steers are placed after the run's current tool round, all at once (`steeringMode: "all"`), and join
 *   that run (`pi.live.run.inputs`), which settles them with its other inputs; a run that answers before
 *   another tool round places them as the next run's inputs.
 * - **Settlements** are read from pi-durable's commits: the inputs of a run settle in one commit, and
 *   are one `AgentResult`. Settled `done` is `agent.settled` (completed), `unanswered` with `aborted` is
 *   `agent.settled` (aborted), any other reason is `agent.failed` with that reason as its code. One
 *   withdrawn while queued (an abort) is logged in `answers`, unannounced.
 * - **`agent.submissions`** is read from pi-durable, which holds every submission: `get` and `pending`
 *   are its records; `answers` is a log derived from them (`answers.ts`), appended once per run (its
 *   run key) by `settle`, live from the commits or by `reconcile` after a crash (`submissions.ts`).
 *   The runtime is its only writer: giving up on messages is `abandon`, the runtime's own.
 * - **Agents** are applied by `AgentConfigs` (`agent.ts`): each conversation's `pi.agent` selects the
 *   agent's tool extension and the extensions it names (`agent.extension`, resolved through `extension`).
 * - **Request ids, senders and parts**: every request is submitted as an input entry of kind
 *   `pikit.input` carrying its request id, and its `sender` and `parts` when it has them (checked
 *   first: a malformed part refuses it) (pi-durable's `InputEntry`): one commit with the input, carried
 *   by a queued or steering input in `pi.inbox`, in the transcript for good, where `agent.observe` gives
 *   each input entry's request id and sender (`observe.ts`). A run's tools, sections and hooks read
 *   `RUN_REQUESTS`: the run's inputs (`pi.live.run.inputs`) as they are when asked, each with the sender
 *   its entry carries; the run's result has the parts of its inputs' entries before its tools'
 *   (`result.ts`), so a reconciliation after a crash logs them as a live settlement would, once.
 * - **Origins** (`ConversationRef.origin`): written in a delegated conversation's `pikit.conversation`
 *   by the delegation that creates it (`delegation.ts`), and given with every ref the runtime builds
 *   from that record (`asRecorded`): a ref given to `dispatch` never sets one.
 * - **The answer as it is written** (`agent.partial`): pi-durable commits the response being generated to
 *   the conversation's `pi.live` (`generation.message`, itself throttled by `progress.partialIntervalMs`),
 *   deferred: memory adopts each at once, storage gets them later (`progress.persistWithinMs`), so the
 *   stored commits would show a preview a second late. While a run goes, the runtime observes the
 *   conversation's `pi.live` as memory adopts it (`observeDoc`) and re-emits its text, at most once per
 *   `partialEveryMs`, and never once the commit that ends the run was seen.
 * - **Queued messages after a failed run**: pi-durable places them in the commit that ends a run failed
 *   by the model (`afterFailedRun: "continue"`, the runtime's): the next run starts with them. A run
 *   that faulted (a bug) or was orphaned (its task's code is gone) keeps them until the next message.
 *
 * Steps that touch one conversation (admissions, aborts, recoveries, settlements) run in that
 * conversation's line, one at a time, so a duplicate check and the submit after it never interleave,
 * and a run is logged and announced by one step only.
 */

import { copyJson, type JsonValue } from "@earendil-works/chord/json";
import {
  type CommitChange,
  type Conversation,
  type ConversationId,
  Harness,
  type HarnessInspection,
  type HarnessOptions,
  type HarnessSettings,
  InboxDoc,
  type InputSubmissionDraft,
  LiveDoc,
  type LiveState,
  type Report,
  ROOT_CONVERSATION_ID,
  type Storage,
  type SubmissionRecord,
  type TaskInspection,
  type UserInput,
  createRegistry,
} from "@earendil-works/pi-durable";
import { type AppContext, type AppEvents, withContextValue } from "@pikit/core";
import {
  type Admission,
  AGENT_STATE,
  type AgentDefinition,
  type AgentRequest,
  type AgentResult,
  type AgentRuntime,
  type AgentSkill,
  type AgentState,
  type AgentSubmissions,
  CONVERSATION,
  type ConversationRef,
  isJsonObject,
  type PendingConversation,
  RUN_REQUESTS,
  type RunRequest,
  type RunRequests,
  type RunSettlement,
  type Sender,
  type SqlDatabase,
} from "@pikit/contracts";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import {
  AgentConfigs,
  AgentStateDoc,
  asRecorded,
  ConversationDoc,
  type DurableExtension,
  type DurableModels,
  type DurableTool,
  effectiveState,
  OFFER_TIMEOUT_MS,
  type Offers,
  offerOf,
} from "./agent.ts";
import { createAnswerLog } from "./answers.ts";
import { AGENT_DELEGATION, type ConversationDelegations, createDelegation } from "./delegation.ts";
import { runContext, toChord } from "./context.ts";
import { harnessEnv } from "./execution.ts";
import { compactionWithin, maxContextTokensProblem } from "./compaction.ts";
import { DEFAULT_IMAGE_BUDGET, type ImageBudget, imageBudgetProblem, imagesExtension } from "./images.ts";
import { checkedParts } from "./parts.ts";
import type { WorkspaceProvider } from "./types.ts";
import { isSettledInput, type SettledInput, settlementOf, toResult } from "./result.ts";
import { RecentMap } from "./recent.ts";
import { openDurableStorage } from "./sql.ts";
import { ABANDONED, AdmissionsDoc, announced, durableId, INPUT_KIND, inputData, runKey, runsOf, senderOfEntry, storedRunsOf } from "./submissions.ts";

export interface DurableRuntimeOptions {
  /**
   * The app's `storage.sqlite` (storage-sqlite, storage-do; portable `storage.sql` alone is not enough). pi-durable's storage is opened over it
   * (`openDurableStorage`) at first use, and the runtime's Harness owns it from then on; the answers log
   * is kept there too (`runtime_pi_answers`), so both live and go with one database.
   */
  db: SqlDatabase;
  /** Days a run stays in `answers` (and `get` reads it from there). Default 7, at least 1. */
  keepSettledDays?: number;
  /** The definition of an agent by name (`agent.definition`), or `undefined` if none has it. */
  agent(name: string): AgentDefinition | undefined;
  /** An installed tool by name (`agent.tool`), for the tools agents name. Without it, only tool objects work. */
  tool?(name: string): DurableTool | undefined;
  /**
   * An installed agent extension by name (`agent.extension`), for the extensions agents name; read each
   * time an agent is applied. Without it, an agent that names an extension cannot run.
   */
  extension?(name: string): DurableExtension | undefined;
  /**
   * An installed skill by name (`agent.skill`, the project's catalog), for the skills agents name; read
   * each time an agent is applied. Without it, only skill objects work.
   */
  skill?(name: string): AgentSkill | undefined;
  /** pi-ai 1.0's models: every model the agents may name (`provider/modelId`). */
  models: DurableModels;
  /**
   * How many images, and how many bytes of them, each model request carries (`images.ts`): past a trigger the oldest
   * are left out down to the target, each replaced in that request by a text naming the file to read again; the
   * stored transcript keeps them. Default `DEFAULT_IMAGE_BUDGET` (8 MiB down to 4 MiB, 100 images down to 80). Every
   * conversation selects it, after its agent's extensions. A target not below its trigger throws.
   */
  requestImages?: ImageBudget;
  /**
   * Compact a conversation as if its model's window were at most this many tokens (`compaction.ts`): each model of a
   * larger window gets a `settings.compaction.modelOverrides` entry moving its thresholds down, read live (a model
   * the providers list later is bounded too). Absent: every model compacts by its own window. One not above
   * `reserveTokens + keepRecentTokens` throws.
   */
  maxContextTokens?: number;
  /**
   * How long an extension's `offerTools` may take at an admission before it counts as failed (default
   * `OFFER_TIMEOUT_MS`): the conversation then keeps the tools that extension offered last, or none.
   */
  offerTimeoutMs?: number;
  /**
   * Where runs report when no caller context is known. Derive it once from `start`'s context:
   * `ctx.derive(() => BACKGROUND_CONTEXT)`, never `start`'s context itself (its deadline). Its values
   * are the Harness's: every task, tool calls included, runs in it.
   */
  events: AppContext;
  /**
   * What `createConversation` makes: `ownerless` (default) a new ownerless conversation each time, for a
   * storage that holds many (a server); `root` the storage's root conversation the first time, then
   * ownerless ones (after a reset), for a storage per conversation (a per-chat Durable Object).
   */
  conversations?: "ownerless" | "root";
  /**
   * pi-durable's run policy (stream, retry, compaction, tool execution, restart limit). The queue modes
   * are the runtime's (queued follow-ups are taken all at once by the next run, steers all at once by
   * the run in progress), and so is what a failed run does with them (`afterFailedRun: "continue"`:
   * `agent.runtime` answers a message queued behind a failure). Extensions are not a host default: each
   * conversation selects exactly its agent's (`AgentDefinition.extensions`, through `extension`), so a
   * default selection would never apply.
   */
  settings?: Omit<HarnessSettings, "extensions" | "steeringMode" | "followUpMode" | "afterFailedRun">;
  /**
   * Builds a conversation's execution environment for its tools (pi-durable's `HarnessOptions.env`).
   * Default: `harnessEnv` over `workspace` and `execution` below.
   */
  env?: HarnessOptions["env"];
  /** The `execution` capability, read at each tool call: the environment of a conversation without a workspace. */
  execution?(): ExecutionEnv | undefined;
  /** The `workspace` capability, read at each tool call: the conversation's own environment, when installed. */
  workspace?(): WorkspaceProvider | undefined;
  /** The clock pi-durable and the answers log use (epoch ms); workerd freezes `Date.now()` between I/O. */
  now?: () => number;
  /**
   * `agent.partial` is emitted at most once per this many ms per conversation (default
   * `PARTIAL_EVERY_MS`); `0`: at each of pi-durable's commits of the partial answer.
   */
  partialEveryMs?: number;
  /**
   * How many conversations' `ConversationRef`s are kept in memory, the most recently used (default
   * `REFS_KEPT`). Another one is read again from its `pikit.conversation` document when needed, so the
   * memory a long-lived process holds is bounded however many conversations it has touched.
   */
  refsKept?: number;
  /**
   * For a host that wakes the process itself (a Durable Object's alarm, pikit's `wakeups`): called by
   * `whenIdle` when nothing is driven but a task sleeps until `at` (a model retry's backoff, a deferred
   * response's poll, a compaction's retry), so the host asks to be woken then; its next `whenIdle`
   * resumes what is due. With it, pi-durable keeps no timer for sleeping tasks (`HarnessOptions.onWake`),
   * which would keep the host alive: with nothing running, a Durable Object can be evicted with the
   * Harness open, and the sleep stays in its storage. A rejection is logged.
   */
  onIdleUntil?(at: number, ctx: AppContext): Promise<void>;
  /**
   * Called once a storage error closed the open Harness (pi-durable never uses a failed one again) and
   * it has closed. The runtime opens another at the next call; nothing it left pending (a run, queued
   * messages, a retry) moves until then. A host that must not wait for a call asks for one (a wakeup,
   * a timer): when is its policy. A storage error while opening the next one rejects that call (and
   * calls this too when the Harness had opened). A throw or rejection is logged.
   */
  onFailure?(error: unknown): void | Promise<void>;
}

export interface DurableRuntime extends AgentRuntime {
  /**
   * `agent.submissions`, read from pi-durable: `get` and `pending` are its records, `answers` the log of
   * every run's end. `dispatch` admits, a run's end settles, `abandon` gives up.
   */
  readonly submissions: AgentSubmissions;
  /**
   * A new conversation, for `conversations.registry` (a first message, a reset): its id, which is the
   * `ConversationRef.conversationId` of every message to it.
   */
  createConversation(ctx: AppContext): Promise<string>;
  /**
   * Bring back a conversation with requests pending (`submissions.pending`), as a host does at start:
   * it is reconfigured, its work resumed, and what pi-durable settled without the run being logged is
   * logged and announced (`reconcile`). Resolves once those of `requestIds` pi-durable still runs or
   * queues have settled, or when `ctx` is cancelled. A conversation that can never run (its agent is no
   * longer defined: `agent_removed`; it is not in the storage: `conversation_missing`) has its queued
   * requests abandoned.
   */
  recover(conversation: ConversationRef, requestIds: readonly string[], ctx: AppContext): Promise<void>;
  /**
   * Give up on requests nothing can answer: those of `requestIds` pi-durable still queues are settled
   * unanswered (reason `abandoned`, detail `reason`) in one commit, logged as one run and announced as
   * `agent.failed` (code `abandoned`, message `reason`). One a run took (`placed`) is left to it, logged.
   */
  abandon(conversation: ConversationRef, requestIds: readonly string[], reason: string, ctx: AppContext): Promise<void>;
  /**
   * Compact the conversation now (pi-durable's manual compaction): its older entries are summarized
   * (with `instructions`, when given, saying what to keep) by its agent's model, and the summary heads
   * what the model sees from then on; the entries stay in storage and in the transcript. It runs while
   * the conversation keeps working, and its summary is placed at once when idle, otherwise at the next
   * turn boundary. Resolves once it settled: `compacted` is `false` when the conversation was too short
   * to cut anything. Rejects when the compaction failed (the model's error), or `ctx` was cancelled.
   */
  compact(conversation: ConversationRef, instructions: string | undefined, ctx: AppContext): Promise<{ compacted: boolean }>;
  /** Whether this worker drives the conversation now: a run going, or a step or an announcement under way. */
  holds(conversation: Pick<ConversationRef, "conversationId">): boolean;
  /**
   * Whether a run goes in the conversation (pi-durable's `pi.live`) and how many messages wait for the
   * next one (its `pi.inbox`): two reads, nothing written.
   */
  status(conversation: ConversationRef, ctx: AppContext): Promise<{ running: boolean; waiting: number }>;
  /**
   * The background tasks a conversation delegated (`delegation.ts`), outside a tool call: what a slash
   * command lists and stops. Each call reaches the given conversation's tasks only.
   */
  readonly delegations: ConversationDelegations;
  /**
   * Resolves `true` once nothing is driven: no task running or due, no step or announcement under way (a
   * task sleeping until a time does not count; `onIdleUntil` is told about it). A Harness a
   * storage error closed drives nothing either (`onFailure` is told about it). `false` as soon as `ctx`
   * is cancelled or the runtime closed.
   */
  whenIdle(ctx: AppContext): Promise<boolean>;
  /** The conversation's `agent.state`, as its tools reach it through `AGENT_STATE`. */
  state(conversation: ConversationRef): AgentState;
  /** pi-durable's live work: tasks and unsettled submissions (opens the Harness). */
  inspect(ctx: AppContext): Promise<HarnessInspection>;
  /** The open Harness and its storage (opens it), for read-only observers (`observe.ts`): commit nothing through them. */
  opened(ctx: AppContext): Promise<{ harness: Harness; storage: Storage }>;
  /** Close the Harness: runs in progress stop and stay pending in the storage; the next worker resumes them. */
  close(ctx: AppContext): Promise<void>;
}

/** Why a conversation can never run: what `recover` abandons its requests for. */
class Unopenable extends Error {
  constructor(
    readonly reason: "agent_removed" | "conversation_missing",
    message: string,
  ) {
    super(message);
  }
}

/** `pi.live`, whose `run` says a conversation is busy. */
const LIVE = "pi.live";

/** How often `agent.partial` is emitted at most, per conversation, by default: a preview's pace, not a stream's. */
export const PARTIAL_EVERY_MS = 1_000;

/**
 * How many conversations' `ConversationRef`s the runtime keeps in memory by default (`refsKept`): a ref
 * is a few hundred bytes, and a miss is one document read.
 */
const REFS_KEPT = 1_000;

/** What the runtime reads of a `pi.live` commit: the run and the response being written. */
type LiveValue = Readonly<Pick<LiveState, "run" | "generation">>;

const DAY = 24 * 60 * 60 * 1_000;
/** The answers log is pruned when the Harness opens, and at most this often after, when a run is logged. */
const PRUNE_EVERY_MS = 60 * 60 * 1_000;
/** Page size of submission scans. */
const SCAN = 500;

/** A run's announcement: the context its events go to, and what its end waits for (its `agent.started`). */
interface RunAnnouncement {
  ctx: AppContext;
  announced: Promise<void>;
}

export function createDurableRuntime(options: DurableRuntimeOptions): DurableRuntime {
  const events = options.events;
  const logger = events.logger;
  const registry = createRegistry();
  const now = options.now ?? Date.now;
  const partialEveryMs = Math.max(0, options.partialEveryMs ?? PARTIAL_EVERY_MS);
  const keepMs = Math.max(1, options.keepSettledDays ?? 7) * DAY;
  const log = createAnswerLog(options.db);
  /** The log's tables, created once (reading `answers` does not need the Harness). */
  let logReady: Promise<void> | undefined;
  const ready = (): Promise<void> =>
    (logReady ??= log.ensure().catch((error: unknown) => {
      logReady = undefined;
      throw error;
    }));
  let prunedAt = 0;
  let closed = false;
  let opening: Promise<Harness> | undefined;
  /** The storage under the open Harness (read directly: scans and entry commit sequences). */
  let storage: Storage | undefined;
  /** A Harness a storage error failed, closing: the next open waits for it (one Harness per storage). */
  let failing: Promise<void> | undefined;
  /** The Harness `opening` gives, from when it opened until `close` or a failure drops it. */
  let current: Harness | undefined;
  /** Detaches the open Harness's commit observer. */
  let unsubscribe: (() => void) | undefined;
  /** Per conversation with a run going, its `pi.live` observer (`agent.partial`), attached or attaching. */
  const previews = new Map<ConversationId, { detach(): void }>();

  /** Every promise in flight (steps, settlements, announcements): what `whenIdle` and `close` wait for. */
  const inflight = new Set<Promise<unknown>>();
  /** Per conversation, its line of steps. */
  const lines = new Map<ConversationId, { tail: Promise<unknown>; queued: number }>();
  /** Conversations with a run going (`pi.live.run`), from the commits. */
  const busy = new Set<ConversationId>();
  /** Per conversation, announcements under way. */
  const announcing = new Map<ConversationId, number>();
  /** Input submissions seen queued, whose placing starts their run (`agent.started`). */
  const queued = new Set<number>();
  /** Per placed input, the first input of its run (`pi.live.run.inputs[0]`): the one a run is named after. */
  const leadOf = new Map<number, number>();
  /** Per input submission queued or placed, its request id: what names a run in `agent.partial`. */
  const requestOf = new Map<number, string>();
  /** Per conversation with a run going, the last `agent.partial`: its run, when, and its text. */
  const partials = new Map<ConversationId, { requestId: string; at: number; text: string }>();
  /** Per request key, the status a submission was created with (set while `dispatch` submits it). */
  const admitting = new Map<string, SubmissionRecord["status"] | undefined>();
  /** Per request key, its run's announcement. */
  const runs = new Map<string, RunAnnouncement>();
  /** Per submission id, who waits for its settlement to be handled (`recover`, `abandon`). */
  const handled = new Map<number, (() => void)[]>();
  /**
   * Known `ConversationRef`s by conversation id, the `refsKept` most recently used: a cache of each
   * conversation's `pikit.conversation` document, written with it (`config.apply` returns what it
   * recorded), so a dropped entry is read back the same (`refOf`).
   */
  const refs = new RecentMap<ConversationId, ConversationRef>(options.refsKept ?? REFS_KEPT);
  /** Resolved at each commit, and at each change of `Harness.wake()` when the host wakes the process (`onIdleUntil`). */
  let commitWaiters: (() => void)[] = [];
  let resolveClosed!: () => void;
  const closedSignal = new Promise<void>((resolve) => (resolveClosed = resolve));

  const track = <T>(work: Promise<T>): Promise<T> => {
    inflight.add(work);
    const done = () => void inflight.delete(work);
    work.then(done, done);
    return work;
  };

  const inLine = <T>(id: ConversationId, work: () => Promise<T>): Promise<T> => {
    let line = lines.get(id);
    if (line === undefined) {
      line = { tail: Promise.resolve(), queued: 0 };
      lines.set(id, line);
    }
    const current = line;
    current.queued++;
    const next = current.tail.then(work);
    current.tail = next
      .catch(() => {})
      .then(() => {
        current.queued--;
        if (current.queued === 0 && lines.get(id) === current) lines.delete(id);
      });
    return track(next);
  };

  const keyOf = (id: ConversationId, requestId: string) => `${id}\u0000${requestId}`;

  const budget = options.requestImages ?? DEFAULT_IMAGE_BUDGET;
  const budgetProblem = imageBudgetProblem(budget);
  if (budgetProblem !== undefined) throw new Error(`agent.runtime: requestImages: ${budgetProblem}`);
  const maxContextTokens = options.maxContextTokens;
  const contextProblem = maxContextTokens === undefined ? undefined : maxContextTokensProblem(maxContextTokens, options.settings?.compaction);
  if (contextProblem !== undefined) throw new Error(`agent.runtime: ${contextProblem}`);
  // Every conversation's last extension: each model request's images bounded, whatever its agent's extensions gave.
  const requestImages = imagesExtension(budget, logger);
  registry.install(requestImages);

  const config = new AgentConfigs({
    models: options.models,
    registry,
    tool: options.tool,
    extension: options.extension,
    skill: options.skill,
    runtimeExtensions: [requestImages],
    // Each tool, section and hook runs with its conversation, its state and the run's requests in its context.
    scope: async (conversationId, ctx) => {
      const ref = await refOf(conversationId);
      if (ref === undefined) return ctx;
      const scoped = withContextValue(RUN_REQUESTS, requestsOf(conversationId), withContextValue(CONVERSATION, ref, withContextValue(AGENT_STATE, stateOf(ref), ctx)));
      return toChord(withContextValue(AGENT_DELEGATION, delegation, scoped));
    },
  });

  // Child conversations of other agents (delegation.ts): their tasks are installed before pi-durable opens,
  // so a restart finds the background ones it must resume.
  const { delegation, tasksOf, extension: delegationExtension } = createDelegation({
    agent: (name) => options.agent(name),
    apply: async (tx, id, ref, agent, offered) => {
      const stored = copyJson(await tx.doc(AgentStateDoc, id)) as { [key: string]: JsonValue };
      await config.apply(tx, id, ref, agent, effectiveState(agent, stored), logger, offered);
    },
    offers: async (id, ref, agent) => offersOf(await harnessOf(events), id, ref, agent, events),
    dispatch: (request, ctx) => runtime.dispatch(request, ctx),
    events,
  });
  registry.install(delegationExtension);

  /** Each tool call's environment: its conversation's workspace when a provider is installed, else `execution`. */
  const env: HarnessOptions["env"] =
    options.env ??
    (options.execution === undefined && options.workspace === undefined
      ? undefined
      : harnessEnv({
          execution: () => options.execution?.(),
          workspace: async (target, context) => {
            const provider = options.workspace?.();
            if (provider === undefined) return undefined;
            const ref = await refOf(target.conversationId);
            if (ref === undefined) throw new Error(`workspace: conversation ${target.conversationId} has no ConversationRef`);
            return (await provider.resolve(ref, context)).env;
          },
        }));

  /**
   * pi-durable's settings, with the runtime's queue modes (`openHarness`). With `maxContextTokens`, `compaction` is a
   * getter: pi-durable reads its settings at each use, so the overrides follow the models the providers list then.
   */
  const fixed: HarnessSettings = { ...options.settings, steeringMode: "all", followUpMode: "all", afterFailedRun: "continue" };
  const harnessSettings: HarnessSettings =
    maxContextTokens === undefined
      ? fixed
      : {
          ...fixed,
          get compaction() {
            const models = typeof options.models === "function" ? options.models() : options.models;
            return compactionWithin(options.settings?.compaction, maxContextTokens, models.getModels());
          },
        };

  const harnessOf = (ctx: AppContext): Promise<Harness> => {
    if (closed) return Promise.reject(new Error("agent.runtime is closed"));
    if (opening !== undefined) return opening;
    const attempt: Promise<Harness> = (failing ?? Promise.resolve())
      .then(() => openHarness(ctx))
      .catch((error: unknown) => {
        // A Harness that failed while opening was dropped already, and another may be opening.
        if (opening === attempt) opening = undefined;
        throw error;
      });
    opening = attempt;
    return attempt;
  };

  /** The open Harness and its storage. */
  const opened = async (ctx: AppContext): Promise<{ harness: Harness; storage: Storage }> => {
    const harness = await harnessOf(ctx);
    if (storage === undefined) throw new Error("agent.runtime: the Harness is open without its storage");
    return { harness, storage };
  };

  /**
   * Open the Harness, reconfigure the conversations with live work (their agents may have changed with
   * a deploy, and their tools must be installed before anything runs), resume the scheduler, announce
   * the runs it resumes, start runs for messages a failed run left queued, and reconcile the
   * conversations that may hold a settlement a crash left unlogged.
   */
  const openHarness = async (ctx: AppContext): Promise<Harness> => {
    await ready();
    const store = await openDurableStorage(options.db);
    const harness = await Harness.open(
      store,
      {
        models: options.models,
        registry,
        // Follow-ups queued while a run goes start the next run together; steers join the run in
        // progress together, after its tool round. A steer is placed in a later commit than the run's
        // other inputs: live and answered runs are still grouped exactly (by the settling commit, by
        // the answer), but a failed run that took a steer, found after a crash, is grouped by placing
        // commit and its steer announced apart (submissions.ts says how steers will be grouped).
        // A run the model failed hands what is queued behind it to the next run, in the commit that ends it.
        settings: harnessSettings,
        ...(env !== undefined && { env }),
        now,
        // The host's wakeup resumes sleeping tasks (`whenIdle`), not a timer that keeps it alive; a change
        // may end a `whenIdle` wait that no commit ends (open's recovery pass).
        ...(options.onIdleUntil !== undefined && { onWake: () => wakeWaiters() }),
        onReport: (report) => reported(report),
      },
      // Tasks run in the Harness's context: the app's values, never a caller's cancellation.
      toChord(runContext(events)),
    );
    if (closed) {
      await harness.close(toChord(ctx)).catch(() => {});
      throw new Error("agent.runtime is closed");
    }
    storage = store;
    current = harness;
    const observation = harness.observeCommits({ advance: (publication) => observe(harness, publication.changes), end: () => {} });
    const unsubscribeCommits = () => observation.detach();
    unsubscribe = unsubscribeCommits;
    harness.subscribeClose(() => dropFailed(harness));
    try {
      await prepareOpened(harness, ctx);
    } catch (error) {
      // Never leave a second Harness over the storage for the next attempt to race.
      unsubscribeCommits();
      if (current === harness) {
        current = undefined;
        storage = undefined;
      }
      await harness.close(toChord(ctx)).catch(() => {});
      throw error;
    }
    void track(prune(now()));
    return harness;
  };

  /**
   * A storage error closes pi-durable's Harness for good: every later call rejects with `SessionFailed`.
   * When the open Harness begins closing and `close` does not close it, drop it at once:
   * the next call opens another over the storage, which finds what the failure left as after a crash
   * (commits are atomic). That open waits until the failed one has closed (one Harness per storage).
   */
  const dropFailed = (harness: Harness): void => {
    if (closed || current !== harness) return;
    current = undefined;
    opening = undefined;
    storage = undefined;
    forget();
    // `whenIdle` waiting for a commit: none comes from a failed Harness.
    wakeWaiters();
    const before = failing;
    const done: Promise<void> = Promise.all([before, harness.closed]).then(
      ([, end]) => {
        if (failing === done) failing = undefined;
        if (end.kind !== "failed" || closed) return;
        logger.error("pi-durable's Harness failed on a storage error; the next call opens it again", {
          error: end.error instanceof Error ? end.error.message : String(end.error),
        });
        // Not awaited: the next open waits for `done`, and a host may open it from here.
        void Promise.resolve()
          .then(() => options.onFailure?.(end.error))
          .catch(logFailure("onFailure failed"));
      },
      () => {
        if (failing === done) failing = undefined;
      },
    );
    failing = done;
  };

  /** What opening does once the Harness is open: see `openHarness`. */
  const prepareOpened = async (harness: Harness, ctx: AppContext): Promise<void> => {
    const inspection = await harness.inspect(toChord(ctx));
    const live = new Set<ConversationId>([...inspection.tasks.map((task) => task.record.conversationId)]);
    const resumed: SubmissionRecord[] = [];
    for (const submission of inspection.submissions) {
      live.add(submission.conversationId);
      if (submission.type !== "input" || submission.requestId === undefined) continue;
      requestOf.set(submission.id, submission.requestId);
      if (submission.status === "queued") {
        queued.add(submission.id);
      } else if (submission.status === "placed") {
        busy.add(submission.conversationId);
        resumed.push(submission);
      }
    }
    for (const id of live) {
      await reconfigure(harness, id, ctx).catch((error: unknown) => {
        logger.error("a conversation with live work could not be reconfigured; it resumes with its last agent", {
          conversation: id,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
    // A resumed run is announced once, named after its first input (the others were queued with it).
    for (const id of new Set(resumed.map((submission) => submission.conversationId))) {
      const inputs = (await harness.snapshot(LiveDoc, id, toChord(ctx)))?.run?.inputs ?? [];
      for (const input of inputs) leadOf.set(input, inputs[0] as number);
    }
    for (const submission of resumed) {
      const ref = await refOf(submission.conversationId, harness);
      if (ref === undefined || submission.requestId === undefined) continue;
      if ((leadOf.get(submission.id) ?? submission.id) !== submission.id) continue;
      const requestId = submission.requestId;
      const key = keyOf(submission.conversationId, requestId);
      // Announced by this runtime before its Harness failed and was opened again: not announced again.
      if (runs.has(key)) continue;
      runs.set(key, { ctx: events, announced: emit(events, "agent.started", { conversation: ref, requestId, resumed: true }) });
    }
    for (const id of busy) preview(harness, id);
    harness.resume();
    // A run may have ended with its log never written (a crash between the two): logged and announced now.
    const admissions = await harness.snapshot(AdmissionsDoc, toChord(ctx));
    for (const key of Object.keys(admissions?.conversations ?? {})) {
      const id = durableId(key);
      if (id !== undefined) void inLine(id, () => reconcile(harness, id)).catch(logFailure("reconciling a conversation's answers failed"));
    }
  };

  /**
   * Every commit: inputs queued, placed (a queued one's run starts: `agent.started`), settled (logged
   * and announced in their conversation's line); conversations' runs starting and ending, and their
   * previews with them (`preview`). Only records: what calls the Harness runs later.
   */
  const observe = (harness: Harness, changes: readonly CommitChange[]) => {
    // The runs that start in this commit, first: a run's inputs are placed in the commit that starts it.
    for (const change of changes) {
      if (change.type !== "document" || change.record.kind !== LIVE || change.conversationId === undefined) continue;
      const id = change.conversationId;
      const value = change.kind === "change" ? (change.value as LiveValue) : undefined;
      if (value?.run !== undefined) {
        busy.add(id);
        preview(harness, id);
      } else {
        busy.delete(id);
        unpreview(id);
      }
      const inputs = value?.run?.inputs ?? [];
      for (const input of inputs) if (!leadOf.has(input)) leadOf.set(input, inputs[0] as number);
    }
    /** Per conversation, the inputs this commit settled: one run's (and those an abort withdrew). */
    const settled = new Map<ConversationId, SettledInput[]>();
    for (const change of changes) {
      if (change.type !== "submission") continue;
      const record = change.value;
      if (record.type !== "input" || record.requestId === undefined) continue;
      const key = keyOf(record.conversationId, record.requestId);
      if (admitting.has(key) && admitting.get(key) === undefined) admitting.set(key, record.status);
      if (record.status === "queued" || record.status === "placed") requestOf.set(record.id, record.requestId);
      if (record.status === "queued") {
        queued.add(record.id);
      } else if (record.status === "placed") {
        // Only the first input of a run announces it; the others were queued with it.
        if (queued.delete(record.id) && (leadOf.get(record.id) ?? record.id) === record.id) startedFromQueue(record.conversationId, record.requestId);
      } else if (isSettledInput(record)) {
        queued.delete(record.id);
        requestOf.delete(record.id);
        settled.set(record.conversationId, [...(settled.get(record.conversationId) ?? []), record]);
      }
    }
    for (const [id, records] of settled) {
      void inLine(id, async () => settle(await harnessOf(events), id, runsOf(records), [])).catch(logFailure("a run ended but it could not be logged"));
    }
    wakeWaiters();
  };

  /**
   * Observe the conversation's `pi.live` while its run goes, for `agent.partial`: as memory adopts each
   * commit, deferred ones included, which the stored commits show only later. Attached after the call
   * that saw the run start (an observer only records), from the value it finds.
   */
  const preview = (harness: Harness, id: ConversationId): void => {
    if (previews.has(id)) return;
    let cancelled = false;
    let attached: { detach(): void } | undefined;
    const entry = {
      detach() {
        cancelled = true;
        attached?.detach();
      },
    };
    previews.set(id, entry);
    const observer = {
      advance: (call: { kind: string; value?: LiveValue }) => {
        // An observer must not throw (pi-durable would detach it and report it).
        try {
          if (!cancelled && call.kind === "value") partial(id, call.value);
        } catch (error) {
          logFailure("agent.partial could not be emitted")(error);
        }
      },
      end: () => {
        if (previews.get(id) === entry) previews.delete(id);
      },
    };
    void track(
      Promise.resolve()
        .then(() => harness.observeDoc(LiveDoc, id, observer, toChord(events)))
        .then(
          (observation) => {
            attached = observation;
            if (cancelled) observation?.detach();
            else if (observation !== undefined) partial(id, observation.value);
          },
          (error: unknown) => {
            if (previews.get(id) === entry) previews.delete(id);
            throw error;
          },
        ),
    ).catch(logFailure("agent.partial: a run's answer could not be observed"));
  };

  const unpreview = (id: ConversationId): void => {
    const entry = previews.get(id);
    previews.delete(id);
    entry?.detach();
  };

  /**
   * `agent.partial` from the conversation's `pi.live` as memory adopts it: the text of the response being
   * written, when `partialEveryMs` passed since the run's last one and it changed. A value with no run
   * ends the run's: an emit still on its way is dropped, so none follows the run's end (whose
   * announcement comes after its commit). Only records (an observer's call): the emit runs later, never
   * awaited by the run; a listener's failure is logged.
   */
  const partial = (id: ConversationId, value: LiveValue | undefined): void => {
    const lead = value?.run?.inputs?.[0];
    const requestId = lead === undefined ? undefined : requestOf.get(lead);
    if (requestId === undefined) {
      partials.delete(id);
      return;
    }
    const last = partials.get(id);
    const at = now();
    if (last?.requestId === requestId && at - last.at < partialEveryMs) return;
    const content = value?.generation?.message?.content ?? [];
    const text = content.flatMap((part) => (part.type === "text" && typeof part.text === "string" ? [part.text] : [])).join("");
    if (text === "" || (last?.requestId === requestId && last.text === text)) return;
    partials.set(id, { requestId, at, text });
    const ctx = runs.get(keyOf(id, requestId))?.ctx ?? events;
    void track(
      Promise.resolve()
        .then(() => refOf(id))
        .then(async (ref) => {
          // The run ended meanwhile: too late for a preview.
          if (ref === undefined || partials.get(id)?.requestId !== requestId) return;
          await emit(ctx, "agent.partial", { conversation: ref, requestId, text });
        }),
    ).catch(logFailure("agent.partial could not be emitted"));
  };

  /** A queued request's run started: `agent.started`, after the announcements of its admission. */
  const startedFromQueue = (id: ConversationId, requestId: string): void => {
    const key = keyOf(id, requestId);
    const before = runs.get(key);
    const ctx = before?.ctx ?? events;
    const announced = Promise.resolve(before?.announced)
      .then(() => refOf(id))
      .then((ref) => (ref === undefined ? undefined : emit(ctx, "agent.started", { conversation: ref, requestId, resumed: false })));
    runs.set(key, { ctx, announced });
    countAnnouncing(id, announced);
  };

  const countAnnouncing = (id: ConversationId, work: Promise<unknown>): void => {
    announcing.set(id, (announcing.get(id) ?? 0) + 1);
    void track(work).finally(() => {
      const left = (announcing.get(id) ?? 1) - 1;
      if (left === 0) announcing.delete(id);
      else announcing.set(id, left);
    });
  };

  /** Emit, logging a listener's failure: an event never fails the run that announces it. */
  const emit = async <K extends "agent.started" | "agent.partial" | "agent.settled" | "agent.failed">(ctx: AppContext, name: K, payload: AppEvents[K]): Promise<void> => {
    try {
      await ctx.emit(name, payload);
    } catch (error) {
      logger.error(`a listener of ${name} failed`, { error: error instanceof Error ? error.message : String(error) });
    }
  };

  /** Prunes the answers log past its retention; a failure only delays it. */
  const prune = async (at: number): Promise<void> => {
    prunedAt = at;
    await log.prune(at - keepMs).catch((error: unknown) => logger.warn("pruning the answers log failed", { error: String(error) }));
  };

  /**
   * Log and announce runs of one conversation (`groups`: each a run's settled inputs, oldest first, in
   * the order to log them), in its line. The one path for a run's end, live or reconciled:
   * 1. only runs whose requests are still in `AdmissionsDoc` count (not logged yet; another step of
   *    the line may have logged them);
   * 2. they are appended to the answers log, idempotently by run key, in one transaction;
   * 3. their requests (and `gone`, requests pi-durable never held) leave `AdmissionsDoc`, in one commit;
   * 4. each is announced, once the announcements of its admission are out (not inputs an abort withdrew
   *    while queued).
   * A crash between 2 and 3 appends the same keys again: nothing changes.
   */
  const settle = async (harness: Harness, id: ConversationId, groups: readonly SettledInput[][], gone: readonly string[]): Promise<void> => {
    try {
      const chord = toChord(events);
      const unlogged = (await harness.snapshot(AdmissionsDoc, chord))?.conversations[String(id)] ?? {};
      const pending = groups.filter((group) => group.some((record) => record.requestId !== undefined && Object.hasOwn(unlogged, record.requestId)));
      if (pending.length === 0 && gone.length === 0) return;
      const ref = await refOf(id, harness);
      const conversation = await harness.conversation(id, chord);
      if (ref === undefined || conversation === undefined) return;
      const results: AgentResult[] = [];
      for (const group of pending) results.push(await toResult(conversation, ref, group, chord));
      const at = now();
      await log.append(
        pending.map((group, index) => ({ key: runKey(group), run: settlementOf(results[index] as AgentResult) })),
        at,
      );
      await harness.commit(async (tx) => {
        const admissions = await tx.doc(AdmissionsDoc);
        const mine = admissions.conversations[String(id)];
        if (mine === undefined) return;
        for (const requestId of [...pending.flat().map((record) => record.requestId ?? ""), ...gone]) delete mine[requestId];
        if (Object.keys(mine).length === 0) delete admissions.conversations[String(id)];
      }, chord);
      if (at - prunedAt >= PRUNE_EVERY_MS) void track(prune(at));
      for (const [index, group] of pending.entries()) {
        const announcements = group.flatMap((record) => {
          const key = keyOf(record.conversationId, record.requestId ?? "");
          const announcement = runs.get(key);
          runs.delete(key);
          return announcement === undefined ? [] : [announcement];
        });
        for (const record of group) leadOf.delete(record.id);
        if (announced(group)) countAnnouncing(id, announce(results[index] as AgentResult, announcements[0]?.ctx ?? events, announcements));
      }
    } finally {
      for (const record of groups.flat()) {
        const waiters = handled.get(record.id);
        handled.delete(record.id);
        for (const wake of waiters ?? []) wake();
      }
    }
  };

  /**
   * Log and announce, at once, every run of the conversation that pi-durable settled and that is not
   * logged yet: the requests in `AdmissionsDoc` it holds settled, grouped exactly by run
   * (`storedRunsOf`), so a run is never split nor merged with another, and has the key it would have
   * had live: one appended before a crash is not appended again. The same path as a live settlement (`settle`); after a crash, on a redelivery,
   * at start and in `recover`. In the conversation's line.
   */
  const reconcile = async (harness: Harness, id: ConversationId): Promise<void> => {
    const chord = toChord(events);
    const unlogged = (await harness.snapshot(AdmissionsDoc, chord))?.conversations[String(id)];
    if (unlogged === undefined || storage === undefined) return;
    const stored = storage;
    const settled: SettledInput[] = [];
    const gone: string[] = [];
    for (const requestId of Object.keys(unlogged)) {
      const record = await stored.submissionByRequest(id, requestId, chord);
      // Never held: its submit failed after the admission was written (`dispatch` runs in this line).
      if (record === undefined) gone.push(requestId);
      else if (isSettledInput(record)) settled.push(record);
    }
    await settle(harness, id, await storedRunsOf(stored, settled, chord), gone);
  };

  /** Announce a run's result in `ctx`, once the announcements before it (admissions, `agent.started`) are out. */
  const announce = async (result: AgentResult, ctx: AppContext, before: readonly RunAnnouncement[]): Promise<void> => {
    await Promise.all(before.map((announcement) => announcement.announced.catch(() => {})));
    if (result.kind === "failed") await emit(ctx, "agent.failed", { ...result, kind: "failed" });
    else await emit(ctx, "agent.settled", { ...result, kind: result.kind });
  };

  /** Drops what the runtime knows of the open Harness's runs, and stops observing it. */
  const forget = (): void => {
    unsubscribe?.();
    unsubscribe = undefined;
    for (const id of [...previews.keys()]) unpreview(id);
    busy.clear();
    queued.clear();
    requestOf.clear();
    partials.clear();
  };

  const wakeWaiters = (): void => {
    const waiters = commitWaiters;
    commitWaiters = [];
    for (const wake of waiters) wake();
  };

  /**
   * pi-durable's reports: failures that fail no call. A storage failure is logged as the Harness closes
   * (`dropFailed`). Work lost to a bug (a task that faulted, a state that cannot migrate, code that
   * threw) is an error; the rest (crashes that ended a run, which its failure announces; a task's own
   * report; a task left on its old code) a warning.
   */
  const reported = (report: Report): void => {
    if (report.kind === "storage_failed") return;
    const task = "task" in report ? report.task : undefined;
    const fields = {
      kind: report.kind,
      error: report.error instanceof Error ? report.error.message : String(report.error),
      ...(task !== undefined && { task: task.kind, taskId: task.id, conversation: task.conversationId }),
      ...("conversationId" in report && report.conversationId !== undefined && { conversation: report.conversationId }),
      ...("extension" in report && report.extension !== undefined && { extension: report.extension }),
      ...("reason" in report && { reason: report.reason }),
      ...("restarts" in report && { restarts: report.restarts }),
      ...("callback" in report && { callback: report.callback }),
    };
    const warning = report.kind === "task_interrupted" || report.kind === "task_error" || report.kind === "task_outdated";
    if (warning) logger.warn(`pi-durable reported ${report.kind}`, fields);
    else logger.error(`pi-durable reported ${report.kind}`, fields);
  };

  /** The conversation's `ConversationRef`, from memory or its `pikit.conversation` document. */
  const refOf = async (id: ConversationId, open?: Harness): Promise<ConversationRef | undefined> => {
    const known = refs.get(id);
    if (known !== undefined) return known;
    const harness = open ?? (await harnessOf(events));
    const recorded = await harness.snapshot(ConversationDoc, id, toChord(events));
    if (recorded === undefined || recorded.key === "") return undefined;
    // Written meanwhile (an admission's commit, after this snapshot's): the newer one stands.
    const written = refs.get(id);
    if (written !== undefined) return written;
    const ref = asRecorded({ key: recorded.key, agent: recorded.agent, conversationId: String(id) }, recorded);
    refs.set(id, ref);
    return ref;
  };

  /** Make the conversation's agent what `prepare` gives for its current state; nothing when its agent is gone. */
  const reconfigure = async (harness: Harness, id: ConversationId, ctx: AppContext, given?: ConversationRef): Promise<void> => {
    const ref = given ?? (await refOf(id, harness));
    const agent = ref === undefined ? undefined : options.agent(ref.agent);
    if (ref === undefined || agent === undefined) return;
    const conversation = await harness.commit(async (tx) => {
      const stored = copyJson(await tx.doc(AgentStateDoc, id)) as { [key: string]: JsonValue };
      return config.apply(tx, id, ref, agent, effectiveState(agent, stored), logger);
    }, toChord(ctx));
    refs.set(id, conversation);
  };

  /**
   * What the extensions of `agent` that declare `offerTools` offer the conversation now (`evaluateOffers`),
   * asked before an admission's commit (they may call other actors, which a commit must not wait for).
   * `undefined` when none of them may declare one: the admission then keeps what is recorded.
   */
  const offersOf = async (harness: Harness, id: ConversationId, given: ConversationRef, agent: AgentDefinition, ctx: AppContext): Promise<Offers | undefined> => {
    // Without `prepare` the extensions are the definition's: none declaring a choice, nothing to read.
    if (agent.prepare === undefined && !(agent.extensions ?? []).some((name) => typeof name === "string" && offerOf(options.extension?.(name)) !== undefined)) return undefined;
    const chord = toChord(ctx);
    const recorded = await harness.snapshot(ConversationDoc, id, chord);
    const stored = await harness.snapshot(AgentStateDoc, id, chord);
    const conversation = recorded === undefined ? given : asRecorded(given, recorded);
    const previous = recorded?.offered === undefined ? undefined : (copyJson(recorded.offered as unknown as JsonValue) as Offers);
    return config.evaluateOffers(agent, conversation, effectiveState(agent, stored), previous, ctx, options.offerTimeoutMs ?? OFFER_TIMEOUT_MS);
  };

  const conversationIdOf = (ref: Pick<ConversationRef, "conversationId" | "key">): ConversationId => {
    const id = durableId(ref.conversationId);
    if (id === undefined) throw new Unopenable("conversation_missing", `conversation ${ref.key}: "${ref.conversationId}" is not a pi-durable conversation id`);
    return id;
  };

  const conversationOf = async (harness: Harness, ref: ConversationRef, ctx: AppContext): Promise<Conversation> => {
    const conversation = await harness.conversation(conversationIdOf(ref), toChord(ctx));
    if (conversation === undefined) throw new Unopenable("conversation_missing", `conversation ${ref.key}: no pi-durable conversation ${ref.conversationId}`);
    return conversation;
  };

  const definitionOf = (ref: ConversationRef): AgentDefinition => {
    const agent = options.agent(ref.agent);
    if (agent === undefined) throw new Unopenable("agent_removed", `no agent.definition "${ref.agent}" for conversation ${ref.key}`);
    return agent;
  };

  /**
   * `RUN_REQUESTS` of a conversation: its run's inputs (`pi.live.run.inputs`) when asked, in order, each
   * with the sender its entry carries (`pikit.input`). Empty with no run going.
   */
  const requestsOf = (id: ConversationId): RunRequests => ({
    async list(ctx) {
      const { harness, storage: stored } = await opened(events);
      const chord = toChord(ctx);
      const inputs = (await harness.snapshot(LiveDoc, id, chord))?.run?.inputs ?? [];
      if (inputs.length === 0) return [];
      const requests: RunRequest[] = [];
      for (const input of inputs) {
        const record = await stored.submission(input, chord);
        if (record?.type !== "input" || record.requestId === undefined) continue;
        const placed = record.entry === undefined ? undefined : await stored.entry(id, record.entry, chord);
        const sender = placed?.entry.kind === INPUT_KIND ? senderOfEntry(placed.entry.data) : undefined;
        requests.push({ requestId: record.requestId, ...(sender !== undefined && { sender }) });
      }
      return requests;
    },
  });

  /** `agent.state` of a conversation: reads its document, updates it with `pi.agent` in one commit. */
  const stateOf = (ref: ConversationRef): AgentState => ({
    async get(ctx) {
      const harness = await harnessOf(events);
      const stored = await harness.snapshot(AgentStateDoc, conversationIdOf(ref), toChord(ctx));
      return effectiveState(options.agent(ref.agent) ?? { name: ref.agent, model: "" }, stored);
    },
    async update(patch, ctx) {
      if (!isJsonObject(patch)) throw new TypeError("agent.state: a patch must be a JSON object");
      const copy = structuredClone(patch) as { [key: string]: JsonValue };
      const harness = await harnessOf(events);
      const id = conversationIdOf(ref);
      const agent = options.agent(ref.agent);
      // One commit: the update and the agent `prepare` gives for it. Commits are serial, so concurrent
      // updates never lose each other's keys.
      return harness.commit(async (tx) => {
        const draft = await tx.doc(AgentStateDoc, id);
        for (const [key, value] of Object.entries(copy)) draft[key] = value;
        const state = effectiveState(agent ?? { name: ref.agent, model: "" }, copyJson(draft) as { [key: string]: JsonValue });
        if (agent !== undefined) await config.apply(tx, id, ref, agent, state, logger);
        return state;
      }, toChord(ctx));
    },
  });

  const logFailure =
    (message: string) =>
    (error: unknown): void => {
      if (closed) return;
      logger.error(message, { error: error instanceof Error ? error.message : String(error) });
    };

  /** Resolves when the submission `id`'s settlement has been handled (registered in its line). */
  const whenHandled = (id: number): Promise<void> =>
    new Promise((resolve) => {
      const waiters = handled.get(id) ?? [];
      waiters.push(resolve);
      handled.set(id, waiters);
    });

  /**
   * `abandon`: settles those of `requestIds` pi-durable still queues unanswered, in one commit (a run
   * that took one keeps it), and waits until that settlement is logged and announced (`settle`, from
   * the commit). The settlement, or `undefined` when none was queued.
   */
  const abandonQueued = async (conversation: ConversationRef, requestIds: readonly string[], reason: string, ctx: AppContext): Promise<RunSettlement | undefined> => {
    const id = durableId(conversation.conversationId);
    if (id === undefined) return undefined;
    const harness = await harnessOf(ctx);
    const step = await inLine(id, async () => {
      if ((await harness.conversation(id, toChord(ctx))) === undefined) return undefined;
      const outcome = await harness.commit(async (tx) => {
        const taken: string[] = [];
        const withdrawn: SubmissionRecord[] = [];
        for (const requestId of new Set(requestIds)) {
          const record = await tx.submissionByRequest(id, requestId);
          if (record?.type !== "input") continue;
          if (record.status === "placed") taken.push(requestId);
          else if (record.status === "queued") withdrawn.push(record);
        }
        withdrawn.sort((a, b) => a.id - b.id);
        const inbox = withdrawn.length === 0 ? undefined : await tx.doc(InboxDoc, id);
        for (const record of withdrawn) {
          tx.settleSubmission(record.id, { status: "unanswered", reason: ABANDONED, detail: reason });
          const index = inbox?.items.findIndex((item) => item.id === record.id) ?? -1;
          if (index >= 0) inbox?.items.splice(index, 1);
        }
        return { taken, withdrawn };
      }, toChord(ctx));
      if (outcome.taken.length > 0) {
        ctx.logger.warn("pending requests a run took are not abandoned: the run settles them", { conversation: conversation.key, requests: outcome.taken, reason });
      }
      const [first] = outcome.withdrawn;
      // Registered in the step: the settlement's own step comes after it in the line.
      return first === undefined ? undefined : { withdrawn: outcome.withdrawn.map((record) => record.requestId ?? ""), logged: whenHandled(first.id) };
    });
    if (step === undefined) return undefined;
    await untilAborted(step.logged, ctx.abortSignal, closedSignal);
    const [first] = step.withdrawn;
    return { conversation, requestId: first as string, requestIds: step.withdrawn, kind: "failed", error: { code: ABANDONED, message: reason } };
  };

  const submissions: AgentSubmissions = {
    async pending(ctx) {
      const { harness, storage: stored } = await opened(ctx);
      const chord = toChord(ctx);
      const live: SubmissionRecord[] = [];
      for (const status of ["queued", "placed"] as const) {
        let cursor: Parameters<Storage["scanSubmissions"]>[2];
        do {
          const page = await stored.scanSubmissions({ status }, SCAN, cursor, chord);
          live.push(...page.items);
          cursor = page.next;
        } while (cursor !== undefined);
      }
      const admissions = (await harness.snapshot(AdmissionsDoc, chord))?.conversations ?? {};
      const byConversation = new Map<ConversationId, PendingConversation>();
      // By submission id, which is admission order: conversations come by their oldest pending request.
      for (const record of live.sort((a, b) => a.id - b.id)) {
        if (record.type !== "input" || record.requestId === undefined) continue;
        const ref = await refOf(record.conversationId, harness);
        if (ref === undefined) continue;
        // An admission time is written before the submit; none only if `AdmissionsDoc` lost it: now.
        const mine = admissions[String(record.conversationId)];
        const admittedAt = mine !== undefined && Object.hasOwn(mine, record.requestId) ? (mine[record.requestId] as number) : now();
        const entry = byConversation.get(record.conversationId) ?? { conversation: ref, requestIds: [], oldestAdmittedAt: admittedAt };
        entry.requestIds.push(record.requestId);
        entry.oldestAdmittedAt = Math.min(entry.oldestAdmittedAt, admittedAt);
        byConversation.set(record.conversationId, entry);
      }
      return [...byConversation.values()];
    },
    async get(conversation, requestId, ctx) {
      const id = durableId(conversation.conversationId);
      if (id === undefined) return undefined;
      const { harness, storage: stored } = await opened(ctx);
      const chord = toChord(ctx);
      const record = await stored.submissionByRequest(id, requestId, chord);
      const ref = record?.type === "input" ? await refOf(id, harness) : undefined;
      if (record === undefined || ref === undefined) return undefined;
      if (!isSettledInput(record)) return { kind: "pending", conversation: ref, requestId };
      // Its run as logged; past the log's retention (or not logged yet), its own settlement in pi-durable.
      await ready();
      const logged = await log.find(String(id), requestId);
      if (logged !== undefined) return { kind: "settled", conversation: ref, requestId, run: logged };
      const handle = await harness.conversation(id, chord);
      if (handle === undefined) return undefined;
      return { kind: "settled", conversation: ref, requestId, run: settlementOf(await toResult(handle, ref, [record], chord)) };
    },
    answers: {
      async read(after, limit) {
        await ready();
        return log.read(after, limit);
      },
    },
  };

  const runtime: DurableRuntime = {
    submissions,

    async createConversation(ctx) {
      const harness = await harnessOf(ctx);
      const chord = toChord(ctx);
      if (options.conversations === "root" && (await harness.conversation(ROOT_CONVERSATION_ID, chord)) === undefined) {
        return String((await harness.root(chord)).id);
      }
      return String((await harness.createConversation({ ownership: { kind: "ownerless" } }, chord)).id);
    },

    async dispatch(request: AgentRequest, ctx: AppContext): Promise<Admission> {
      const given = request.conversation;
      // The conversation as its runs see it: the given ref with the channel recorded with the conversation.
      let ref = given;
      const { requestId } = request;
      const sender = senderOf(request);
      const parts = request.parts === undefined ? [] : checkedParts(request.parts, `dispatch(${requestId})`);
      const agent = definitionOf(ref);
      const harness = await harnessOf(ctx);
      const id = conversationIdOf(ref);
      const key = keyOf(id, requestId);
      let announced!: () => void;
      const admissionAnnounced = new Promise<void>((resolve) => (announced = resolve));
      let admission: Admission;
      try {
        admission = await inLine(id, async () => {
          const conversation = await conversationOf(harness, ref, ctx);
          // Asked before the commit, in the line: no other admission of the conversation records between.
          const offered = await offersOf(harness, id, given, agent, ctx);
          // One commit: the duplicate check, the agent `prepare` gives (with the tools offered now), and the admission's time.
          const existing = await conversation.commit(async (tx) => {
            const found = await tx.submissionByRequest(id, requestId);
            if (found !== undefined) {
              ref = asRecorded(given, await tx.doc(ConversationDoc, id));
              return found;
            }
            const stored = copyJson(await tx.doc(AgentStateDoc, id)) as { [key: string]: JsonValue };
            ref = await config.apply(tx, id, given, agent, effectiveState(agent, stored), logger, offered);
            const admissions = await tx.doc(AdmissionsDoc);
            if (admissions.conversations[String(id)] === undefined) admissions.conversations[String(id)] = {};
            (admissions.conversations[String(id)] as { [requestId: string]: number })[requestId] = now();
            return undefined;
          }, toChord(ctx));
          refs.set(id, ref);
          if (existing !== undefined) {
            // A redelivery. Settled: its run (and every run of the conversation) may never have been
            // logged (a crash); still live: make sure something drives it.
            if (isSettledInput(existing)) await reconcile(harness, id);
            else harness.resume();
            return { kind: "duplicate", requestId } as const;
          }
          runs.set(key, { ctx: runContext(ctx), announced: admissionAnnounced });
          admitting.set(key, undefined);
          try {
            const draft: InputSubmissionDraft = {
              type: "input",
              content: inputOf(request),
              requestId,
              ...(request.whenBusy === "steer" && { whenBusy: "steer" }),
              // The request id, its sender and parts are placed with the input, in its entry (pi-durable's `InputEntry`): one commit, kept in the transcript.
              entry: { kind: INPUT_KIND, data: inputData(requestId, sender, parts) },
            };
            const submission = await conversation.submit(draft, toChord(ctx));
            const status = admitting.get(key) ?? (await submission.status(toChord(ctx))).status;
            return { kind: status === "queued" ? "queued" : "started", requestId } as const;
          } catch (error) {
            runs.delete(key);
            throw error;
          } finally {
            admitting.delete(key);
          }
        });
      } catch (error) {
        announced();
        throw error;
      }
      // The run may be going already; its end is announced only after `announced()`, so
      // `agent.dispatched`, `agent.started` and its result arrive in that order.
      try {
        await ctx.emit("agent.dispatched", { conversation: ref, admission, ...(sender !== undefined && { sender }) });
        if (admission.kind === "started") await emit(runContext(ctx), "agent.started", { conversation: ref, requestId, resumed: false });
      } finally {
        announced();
      }
      return admission;
    },

    async abort(conversation: ConversationRef, ctx: AppContext): Promise<void> {
      const harness = await harnessOf(ctx);
      const id = conversationIdOf(conversation);
      await inLine(id, async () => (await conversationOf(harness, conversation, ctx)).abort(toChord(ctx)));
    },

    async compact(conversation: ConversationRef, instructions: string | undefined, ctx: AppContext): Promise<{ compacted: boolean }> {
      const harness = await harnessOf(ctx);
      const id = conversationIdOf(conversation);
      const chord = toChord(ctx);
      // In the conversation's line: its agent (and so the model that summarizes) as `prepare` gives it now.
      const task = await inLine(id, async () => {
        const handle = await conversationOf(harness, conversation, ctx);
        await reconfigure(harness, id, ctx, options.agent(conversation.agent) === undefined ? undefined : conversation);
        return handle.compact(instructions === undefined || instructions.trim() === "" ? undefined : instructions, chord);
      });
      const { outcome } = (await harness.waitForTask(task, chord)).state;
      if (outcome.status !== "completed") {
        throw new Error(outcome.status === "failed" ? `the compaction failed: ${outcome.error.message}` : `the compaction ended unfinished (${outcome.status})`);
      }
      const { entryId, submissionId } = outcome.result;
      // A conversation-owned summary is a write, placed at once when idle, else at the next boundary.
      if (submissionId !== undefined) await (await harness.submission(submissionId, chord))?.wait(chord);
      return { compacted: entryId !== undefined || submissionId !== undefined };
    },

    async status(conversation: ConversationRef, ctx: AppContext) {
      const harness = await harnessOf(ctx);
      const id = conversationIdOf(conversation);
      const chord = toChord(ctx);
      const [live, inbox] = await Promise.all([harness.snapshot(LiveDoc, id, chord), harness.snapshot(InboxDoc, id, chord)]);
      return { running: live?.run !== undefined, waiting: (inbox?.items ?? []).filter((item) => item.mode !== "write").length };
    },

    delegations: {
      list: async (conversation, ctx) => tasksOf(await harnessOf(ctx), conversationIdOf(conversation)).list(toChord(ctx)),
      progress: async (conversation, id, ctx) => tasksOf(await harnessOf(ctx), conversationIdOf(conversation)).progress(id, toChord(ctx)),
      cancel: async (conversation, id, ctx) => tasksOf(await harnessOf(ctx), conversationIdOf(conversation)).cancel(id, toChord(ctx)),
    },

    async resume(conversation: ConversationRef, ctx: AppContext): Promise<void> {
      const harness = await harnessOf(ctx);
      const id = conversationIdOf(conversation);
      await inLine(id, async () => {
        await conversationOf(harness, conversation, ctx);
        await reconfigure(harness, id, ctx, options.agent(conversation.agent) === undefined ? undefined : conversation);
        harness.resume();
      });
    },

    async recover(conversation: ConversationRef, requestIds: readonly string[], ctx: AppContext): Promise<void> {
      let waits: Promise<void>[];
      try {
        definitionOf(conversation);
        const { harness, storage: stored } = await opened(ctx);
        const id = conversationIdOf(conversation);
        waits = await inLine(id, async () => {
          await conversationOf(harness, conversation, ctx);
          await reconfigure(harness, id, ctx, conversation);
          harness.resume();
          await reconcile(harness, id);
          const pending: Promise<void>[] = [];
          for (const requestId of requestIds) {
            const record = await stored.submissionByRequest(id, requestId, toChord(ctx));
            // Live: its settlement is handled in this line, after this step.
            if (record !== undefined && !isSettledInput(record)) pending.push(whenHandled(record.id));
          }
          return pending;
        });
      } catch (error) {
        // Retrying at every start cannot help: the user is told instead of waiting for good.
        if (error instanceof Unopenable) return runtime.abandon(conversation, requestIds, error.reason, ctx);
        throw error;
      }
      await untilAborted(Promise.all(waits), ctx.abortSignal, closedSignal);
    },

    async abandon(conversation: ConversationRef, requestIds: readonly string[], reason: string, ctx: AppContext): Promise<void> {
      const run = await abandonQueued(conversation, requestIds, reason, ctx);
      if (run === undefined) return;
      ctx.logger.warn("pending requests were abandoned unanswered; their channel tells the user", { conversation: conversation.key, requests: run.requestIds, reason });
    },

    holds(conversation: Pick<ConversationRef, "conversationId">): boolean {
      const id = Number(conversation.conversationId) as ConversationId;
      return lines.has(id) || busy.has(id) || announcing.has(id);
    },

    async whenIdle(ctx: AppContext): Promise<boolean> {
      for (;;) {
        if (closed || ctx.abortSignal?.aborted) return false;
        if (inflight.size > 0) {
          await untilAborted(Promise.allSettled([...inflight]), ctx.abortSignal, closedSignal);
          continue;
        }
        if (opening === undefined) return true;
        const harness = await opening.catch(() => undefined);
        if (harness === undefined) return !closed;
        const committed = new Promise<void>((resolve) => commitWaiters.push(resolve));
        // With `onIdleUntil`, no timer wakes the sleeping tasks that are due: this call, from the host's wakeup, does.
        if (options.onIdleUntil !== undefined && current === harness) harness.resume();
        const inspection = await harness.inspect(toChord(ctx)).catch(() => undefined);
        if (inspection === undefined) {
          // Dropped meanwhile (a storage error): look again, at what is open now.
          if (current !== harness) continue;
          return false;
        }
        if (inflight.size === 0 && !inspection.tasks.some(driven)) {
          const at = sleepsUntil(inspection);
          if (options.onIdleUntil !== undefined && at !== undefined) await options.onIdleUntil(at, ctx).catch(logFailure("onIdleUntil failed"));
          return !closed;
        }
        await untilAborted(Promise.race([committed, ...inflight]), ctx.abortSignal, closedSignal);
      }
    },

    state: (conversation) => stateOf(conversation),

    async inspect(ctx) {
      return (await harnessOf(ctx)).inspect(toChord(ctx));
    },

    opened,

    async close(ctx: AppContext): Promise<void> {
      if (closed) return;
      closed = true;
      resolveClosed();
      for (const waiters of handled.values()) for (const wake of waiters) wake();
      handled.clear();
      await failing;
      const open = opening;
      if (open !== undefined) {
        const harness = await open.catch(() => undefined);
        forget();
        // Runs in progress stop here and stay pending in the storage, for the next worker.
        if (harness !== undefined) await untilAborted(harness.close(toChord(ctx)), ctx.abortSignal);
      }
      await untilAborted(Promise.allSettled([...inflight]), ctx.abortSignal);
      storage = undefined;
      runs.clear();
    },
  };
  return runtime;
}

/** Live work this process drives now: a task running or about to (a sleeping one past its time included). */
function driven(task: TaskInspection): boolean {
  return task.state.kind === "running" || task.state.kind === "pending";
}

/**
 * When the earliest sleeping task is due (a model retry's backoff, a deferred response's poll, a
 * compaction's retry: pi-durable's sleeps, which survive a restart), or `undefined` when none sleeps.
 * A sleep that waits only for signals (no `until`) has no time to be due at.
 */
function sleepsUntil(inspection: HarnessInspection): number | undefined {
  let at: number | undefined;
  for (const { state } of inspection.tasks) if (state.kind === "sleeping" && state.until !== undefined && (at === undefined || state.until < at)) at = state.until;
  return at;
}

/** Resolves when `work` settles, `signal` aborts, or `stop` resolves, whichever comes first. */
async function untilAborted(work: Promise<unknown>, signal: AbortSignal | undefined, stop?: Promise<void>): Promise<void> {
  const settled = work.then(
    () => {},
    () => {},
  );
  const racers: Promise<void>[] = [settled];
  if (stop !== undefined) racers.push(stop);
  let onAbort: (() => void) | undefined;
  if (signal !== undefined) {
    racers.push(
      new Promise<void>((resolve) => {
        onAbort = resolve;
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", onAbort, { once: true });
      }),
    );
  }
  await Promise.race(racers);
  if (onAbort !== undefined) signal?.removeEventListener("abort", onAbort);
}

/** `request.sender` as stored, checked: its channel and id are non-empty text. */
function senderOf(request: AgentRequest): Sender | undefined {
  const sender = request.sender as Partial<Sender> | undefined;
  if (sender === undefined) return undefined;
  if (typeof sender?.channel !== "string" || sender.channel === "" || typeof sender.id !== "string" || sender.id === "") {
    throw new TypeError(`dispatch(${request.requestId}): a sender has a channel and an id, both non-empty text`);
  }
  return { channel: sender.channel, id: sender.id };
}

/**
 * What the model reads of `request`: its prompt, and its images after it as pi-ai's `ImageContent`
 * (`AgentRequest.images`); the prompt alone when it has none.
 */
function inputOf(request: AgentRequest): UserInput {
  const images = request.images ?? [];
  if (images.length === 0) return request.prompt;
  return [{ type: "text", text: request.prompt }, ...images.map(({ mimeType, data }) => ({ type: "image" as const, mimeType, data }))];
}

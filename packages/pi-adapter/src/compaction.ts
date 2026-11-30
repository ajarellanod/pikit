/**
 * Compaction for models with huge windows (README.md, "Compacting before the window is full"). pi-durable compacts a
 * conversation once its context passes `contextWindow - reserveTokens` of its model (a background compaction from
 * `backgroundTokens` below that): with a 1M-token window, at ~950k tokens. Until then every request carries the whole
 * history, and the conversation's process holds it: a long thread costs that much on every turn, and a Durable
 * Object's 128 MB fills long before.
 *
 * `maxContextTokens` makes every model whose window exceeds it compact as if its window were that many tokens:
 * pi-durable's `compaction.modelOverrides`, keyed `provider/modelId`, get for each such model
 * `reserveTokens = contextWindow - maxContextTokens + reserveTokens` (the model's own override's, else the general
 * one, else pi-durable's default). pi-durable reads that entry at the threshold check, after an overflow and when a
 * compaction selects its cut; `backgroundTokens` and `keepRecentTokens` keep their meaning below the lower
 * threshold. A model of a smaller window is left as it is. A provider-failover chain (`failover/<chain>`, whose
 * window is its first model's) and an account (`anthropic-2/...`) are models like any other.
 */

import { type CompactionSettings, DEFAULT_COMPACTION_POLICY } from "@earendil-works/pi-durable";

/** What `compactionWithin` reads of a model: its `provider/id` and its window. */
export interface WindowedModel {
  readonly provider: string;
  readonly id: string;
  readonly contextWindow: number;
}

/**
 * `compaction` with an override for each of `models` whose window exceeds `maxContextTokens`, so it compacts as if
 * its window were `maxContextTokens`; the other fields and overrides as given.
 */
export function compactionWithin(compaction: CompactionSettings | undefined, maxContextTokens: number, models: Iterable<WindowedModel>): CompactionSettings {
  const given = compaction?.modelOverrides ?? {};
  const overrides: Record<string, NonNullable<CompactionSettings["modelOverrides"]>[string]> = { ...given };
  for (const model of models) {
    if (!(model.contextWindow > maxContextTokens)) continue;
    const key = `${model.provider}/${model.id}`;
    const own = given[key];
    const reserveTokens = own?.reserveTokens ?? compaction?.reserveTokens ?? DEFAULT_COMPACTION_POLICY.reserveTokens;
    overrides[key] = { ...own, reserveTokens: model.contextWindow - maxContextTokens + reserveTokens };
  }
  return { ...compaction, modelOverrides: overrides };
}

/**
 * Why `maxContextTokens` cannot bound `compaction` (an integer above the general `reserveTokens` plus
 * `keepRecentTokens`, else a compaction could never bring the context under it), or `undefined`.
 */
export function maxContextTokensProblem(maxContextTokens: number, compaction: CompactionSettings | undefined): string | undefined {
  const reserve = compaction?.reserveTokens ?? DEFAULT_COMPACTION_POLICY.reserveTokens;
  const keep = compaction?.keepRecentTokens ?? DEFAULT_COMPACTION_POLICY.keepRecentTokens;
  if (!Number.isSafeInteger(maxContextTokens) || maxContextTokens <= reserve + keep) {
    return `maxContextTokens must be an integer above reserveTokens + keepRecentTokens (${reserve} + ${keep} = ${reserve + keep}), got ${String(maxContextTokens)}`;
  }
  return undefined;
}

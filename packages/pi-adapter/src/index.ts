// Public surface of @pikit/pi-adapter: the only package that imports Pi (pi-durable 1.0, pi-ai 1.0).
// Its pikit-facing surface follows the core's stability rule; its Pi-facing internals do not. Neutral:
// it runs on a server (storage-sqlite) and in a Cloudflare Durable Object (storage-do) alike.

export { createDurableRuntime, PARTIAL_EVERY_MS } from "./runtime.ts";
export { PARTS_DETAIL, withParts } from "./parts.ts";
export type { DurableRuntime, DurableRuntimeOptions } from "./runtime.ts";
export type { ConversationDelegations } from "./delegation.ts";
export { openDurableStorage, type SqliteDatabase, SqliteStorage, splitSqlStatements, sqliteDatabaseFrom } from "./sql.ts";
export { AgentStateDoc, ConversationDoc, extensionName, OFFER_TIMEOUT_MS, offerTools } from "./agent.ts";
export type { DurableExtension, DurableModels, DurableTool, Offers, ToolOffer } from "./agent.ts";
export type { DurableMessage, DurableUsage } from "./result.ts";
export { toChord } from "./context.ts";
export { modelRefOf, modelsFrom, parseModelName } from "./models.ts";
export { createModelComplete } from "./complete.ts";
export { boundImages, brokenImageText, DEFAULT_IMAGE_BUDGET, dropBrokenImages, imageBudgetProblem, isBrokenImage, omittedImageText, REQUEST_IMAGES_EXTENSION } from "./images.ts";
export type { BoundedImages, ImageBudget } from "./images.ts";
export { compactionWithin, maxContextTokensProblem } from "./compaction.ts";
export type { ModelsOptions } from "./models.ts";
export { createObserver, OBSERVE_MAX_PAGE, OBSERVE_PAGE } from "./observe.ts";
export type { ObservedRuntime } from "./observe.ts";
export { driveSlice, nextWakeAt, nextWakeAtOf } from "./wakeups.ts";
export type { DriveSliceOptions, SliceResult, WakeOptions } from "./wakeups.ts";
export { harnessEnv } from "./execution.ts";
export type { HarnessEnvSources } from "./execution.ts";
export { loginInteraction } from "./credentials.ts";
export type { LoginTerminal } from "./credentials.ts";
export type { Workspace, WorkspaceProvider } from "./types.ts";
export { ATTACHMENTS_DIR, AttachmentTooLarge, base64Of, collectAttachments, readBounded, safeName, sizeOf, writeAttachments } from "./attachments.ts";
export type { AttachmentLimits, AttachmentSource, AttachmentTargets, CollectedAttachments, CollectOptions, PendingFile } from "./attachments.ts";

// Pi's types, for components that implement or wire them without importing Pi (only the adapter does).
export type { Extension, HarnessInspection, ToolRegistration } from "@earendil-works/pi-durable";
export type { ExecutionEnv } from "@earendil-works/pi-durable/env";
export type { AuthInteraction, AuthOperationOptions, Credential, CredentialInfo, CredentialStore } from "@earendil-works/pi-ai";
export type { Models, Provider } from "@earendil-works/pi-ai/models";

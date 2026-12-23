/** @platform/llm: talks to a language model. Server-only. Making one sends nothing; only `next` does. */
import { anthropic } from "./anthropic";
import { compatible } from "./compatible";
import type { Model, ModelConfig } from "./model";

export * from "./model";
export const createModel = (config: ModelConfig, fetch?: typeof globalThis.fetch): Model => (config.provider === "anthropic" ? anthropic(config, fetch) : compatible(config, fetch));

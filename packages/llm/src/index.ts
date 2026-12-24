/** @platform/llm: talks to a language model. Server-only. Making one sends nothing; only `next` does. */
import { anthropic } from "./anthropic";
import { compatible } from "./compatible";
import { PROVIDER, type Model, type ModelConfig } from "./model";
import { responses } from "./responses";

export * from "./model";
const APIS = { messages: anthropic, responses, chat: compatible };
export const createModel = (config: ModelConfig, fetch?: typeof globalThis.fetch): Model => APIS[PROVIDER[config.provider].api](config, fetch);

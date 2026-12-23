/** What the platform needs from a language model, whoever provides it. No provider's code is loaded from here. */

export const PROVIDERS = ["anthropic", "compatible"] as const;
export type Provider = (typeof PROVIDERS)[number];

export interface ModelConfig {
  provider: Provider;
  /** For `compatible`: where its API is, such as `http://localhost:11434/v1`. */
  baseUrl?: string | undefined;
  model: string;
  apiKey?: string | undefined;
}

export interface Tool {
  name: string;
  description: string;
  /** JSON Schema for an object. */
  input: Record<string, unknown> & { type: "object" };
}

/** One part of a conversation, oldest first. Only ever added to: what a model said goes back to it unchanged. */
export type Turn =
  | { role: "user"; text: string }
  | { role: "model"; reply: Reply }
  | { role: "tools"; results: { id: string; text: string; failed?: boolean }[] };

export interface Call {
  id: string;
  name: string;
  /** Whatever the model wrote. Check it before using it. Undefined if it couldn't be read at all. */
  input: unknown;
}

export interface Reply {
  text: string;
  /** Tools it wants used. Empty unless `end` is "tools". */
  calls: Call[];
  /** `more` means ask again, with this added. `cut` means it ran out of room. */
  end: "done" | "tools" | "more" | "cut" | "refused";
  /** The reply as the provider sent it. */
  raw: unknown;
}

export interface Request {
  system: string;
  tools: Tool[];
  turns: Turn[];
}

export interface Model {
  next(request: Request, signal?: AbortSignal): Promise<Reply>;
}

/** Something went wrong that a person can be told about. Never carries what the provider wrote back. */
export class ModelProblem extends Error {
  override name = "ModelProblem";
}

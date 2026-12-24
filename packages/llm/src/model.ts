/** What the platform needs from a language model, whoever provides it. No provider's code is loaded from here. */

export const PROVIDERS = ["anthropic", "openai", "chatgpt", "openrouter", "opencode", "opencode-go", "google", "mistral", "groq", "deepseek", "xai", "ollama", "minimax", "moonshot", "zai", "vercel", "compatible"] as const;
export type Provider = (typeof PROVIDERS)[number];

export interface ProviderInfo {
  name: string;
  /** Which API it's spoken to with: Anthropic's own, OpenAI's Responses, or the widely copied "chat completions". */
  api: "messages" | "responses" | "chat";
  /** Where its API is. Left out when an admin gives the address. */
  url?: string;
  /** `personal` means each person signs in with their own plan, and there's no shared key. */
  key: "required" | "optional" | "personal";
  /** A model to start from. Has to be able to use tools. */
  model: string;
  /** Where to get a key. */
  keys?: string;
}

export const PROVIDER: Record<Provider, ProviderInfo> = {
  anthropic: { name: "Anthropic", api: "messages", url: "https://api.anthropic.com", key: "required", model: "claude-opus-5-6", keys: "https://platform.claude.com/settings/keys" },
  openai: { name: "OpenAI", api: "responses", url: "https://api.openai.com/v1", key: "required", model: "gpt-6.3-astra", keys: "https://platform.openai.com/api-keys" },
  chatgpt: { name: "ChatGPT", api: "responses", url: "https://api.openai.com/v1", key: "personal", model: "gpt-6.2-sol" },
  openrouter: { name: "OpenRouter", api: "chat", url: "https://openrouter.ai/api/v1", key: "required", model: "anthropic/claude-sonnet-5.6", keys: "https://openrouter.ai/settings/keys" },
  // OpenCode translates, so every one of its text models can be used through this one API.
  opencode: { name: "OpenCode Zen", api: "chat", url: "https://opencode.ai/inference/openai/v1", key: "required", model: "claude-sonnet-5-6", keys: "https://opencode.ai/auth" },
  "opencode-go": { name: "OpenCode Go", api: "chat", url: "https://opencode.ai/inference/go/openai/v1", key: "required", model: "glm-5.4", keys: "https://opencode.ai/auth" },
  google: { name: "Google", api: "chat", url: "https://generativelanguage.googleapis.com/v1beta/openai", key: "required", model: "gemini-helium", keys: "https://aistudio.google.com/apikey" },
  mistral: { name: "Mistral", api: "chat", url: "https://api.mistral.ai/v1", key: "required", model: "mistral-large-latest", keys: "https://console.mistral.ai/api-keys" },
  groq: { name: "Groq", api: "chat", url: "https://api.groq.com/openai/v1", key: "required", model: "openai/gpt-oss-120b", keys: "https://console.groq.com/keys" },
  deepseek: { name: "DeepSeek", api: "chat", url: "https://api.deepseek.com", key: "required", model: "deepseek-v4-pro", keys: "https://platform.deepseek.com/api_keys" },
  xai: { name: "xAI", api: "responses", url: "https://api.grok.com/v1", key: "required", model: "grok-4.7", keys: "https://console.x.ai" },
  ollama: { name: "Ollama Cloud", api: "chat", url: "https://ollama.com/v1", key: "required", model: "glm-5.4", keys: "https://ollama.com/settings/keys" },
  // Takes both kinds of key: from its M Plan subscription, and pay-as-you-go.
  minimax: { name: "MiniMax", api: "chat", url: "https://api.minimax.io/v1", key: "required", model: "MiniMax-M4", keys: "https://platform.minimax.io/console/plan" },
  moonshot: { name: "Moonshot", api: "chat", url: "https://api.moonshot.ai/v1", key: "required", model: "kimi-k3.1-pro", keys: "https://platform.kimi.ai/console/api-keys" },
  zai: { name: "Z.ai", api: "chat", url: "https://api.z.ai/api/paas/v4", key: "required", model: "glm-5.4", keys: "https://z.ai/manage-apikey/apikey-list" },
  vercel: { name: "Vercel AI Gateway", api: "chat", url: "https://ai-gateway.vercel.sh/v1", key: "required", model: "anthropic/claude-sonnet-5.6", keys: "https://vercel.com/docs/ai-gateway" },
  compatible: { name: "Your own server", api: "chat", key: "optional", model: "" },
};
/** What a workspace can share: anything that isn't one person's own plan. */
export const SHAREABLE = PROVIDERS.filter((p) => PROVIDER[p].key !== "personal");
/** What a person can bring. Not an address of their choosing: the server would send whatever they can see to it, from inside its own network. */
export const OWNABLE = PROVIDERS.filter((p) => PROVIDER[p].url !== undefined);

export interface ModelConfig {
  provider: Provider;
  /** For `compatible`: where its API is, such as `http://localhost:11434/v1`. */
  baseUrl?: string | undefined;
  model: string;
  /** The provider's key or, for `chatgpt`, the person's access token. */
  apiKey?: string | undefined;
  /** The same for every request about one question. Means nothing to anyone else. */
  conversation?: string | undefined;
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

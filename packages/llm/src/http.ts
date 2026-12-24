import { ModelProblem, PROVIDER, type ModelConfig } from "./model";

/**
 * Sends one request to the provider. Built-in providers are only ever spoken to
 * at their own address, whatever `baseUrl` says.
 */
export async function post({ provider, baseUrl, apiKey, conversation }: ModelConfig, path: string, body: object, fetch: typeof globalThis.fetch, signal: AbortSignal | undefined, limit: AbortSignal): Promise<Response> {
  const address = PROVIDER[provider].url ?? baseUrl;
  try {
    return await fetch(`${address!.replace(/\/+$/, "")}${path}`, {
      method: "POST",
      // Following one could take what's sent somewhere nobody chose.
      redirect: "error",
      headers: {
        "content-type": "application/json",
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
        // OpenCode asks apps to say which they are, and which requests belong together. Go refuses those that don't.
        ...(provider === "opencode" || provider === "opencode-go" ? { "user-agent": "docket-assistant/1.0", ...(conversation ? { "x-opencode-session": conversation } : {}) } : {}),
      },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
    });
  } catch (e) {
    throw unreachable(e, signal, limit);
  }
}

/** What to throw when a connection fails, before or during an answer. */
export function unreachable(e: unknown, signal: AbortSignal | undefined, limit: AbortSignal): unknown {
  if (signal?.aborted || e instanceof ModelProblem) return e;
  return new ModelProblem(limit.aborted ? "The provider took too long to answer." : "Couldn't reach the provider.");
}

export function refused(status: number): ModelProblem {
  if (status === 401 || status === 403) return new ModelProblem("The provider refused the API key.");
  if (status === 404) return new ModelProblem("The provider doesn't have that model, or its address is wrong.");
  if (status === 429) return new ModelProblem("The provider is refusing more requests for now. Try again in a few minutes.");
  return new ModelProblem(`The provider reported a problem (${status}).`);
}

export const checkKey = ({ provider, baseUrl, apiKey }: ModelConfig): void => {
  const { key, url } = PROVIDER[provider];
  if (key !== "optional" && !apiKey) throw new ModelProblem("The assistant needs an API key.");
  if (!url && !baseUrl) throw new ModelProblem("The assistant needs the address of its provider.");
};

export const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

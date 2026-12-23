import Anthropic from "@anthropic-ai/sdk";
import { ModelProblem, type Call, type Model, type ModelConfig, type Reply, type Turn } from "./model";

type Param = Anthropic.Beta.BetaMessageParam;

const param = (t: Turn): Param => {
  switch (t.role) {
    case "user":
      return { role: "user", content: t.text };
    case "model":
      return { role: "assistant", content: t.reply.raw as Anthropic.Beta.BetaContentBlockParam[] };
    case "tools":
      return { role: "user", content: t.results.map((r) => ({ type: "tool_result" as const, tool_use_id: r.id, content: r.text, ...(r.failed ? { is_error: true } : {}) })) };
  }
};

const END: Partial<Record<string, Reply["end"]>> = { end_turn: "done", stop_sequence: "done", tool_use: "tools", pause_turn: "more", refusal: "refused" };

/** Claude, through Anthropic's API. */
export function anthropic({ model, apiKey }: ModelConfig, fetch?: typeof globalThis.fetch): Model {
  if (!apiKey) throw new ModelProblem("The assistant needs an API key.");
  // All spelled out, so nothing in the server's environment can send this somewhere else.
  const client = new Anthropic({ apiKey, authToken: null, baseURL: "https://api.anthropic.com", timeout: 5 * 60_000, maxRetries: 2, ...(fetch ? { fetch } : {}) });
  return {
    async next({ system, tools, turns }, signal) {
      try {
        const res = await client.beta.messages.create(
          {
            model,
            max_tokens: 16_000,
            system,
            tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input })),
            messages: turns.map(param),
            cache_control: { type: "ephemeral" },
            // If the model declines a harmless question, Anthropic tries another of its models.
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
          },
          { signal },
        );
        const end = END[res.stop_reason ?? ""] ?? "cut";
        return {
          text: res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n\n"),
          // A reply that stopped for any other reason can hold half-written calls.
          calls: end === "tools" ? res.content.flatMap((b): Call[] => (b.type === "tool_use" ? [{ id: b.id, name: b.name, input: b.input }] : [])) : [],
          end,
          raw: res.content,
        };
      } catch (e) {
        if (signal?.aborted) throw e;
        if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) throw new ModelProblem("The provider refused the API key.");
        if (e instanceof Anthropic.NotFoundError) throw new ModelProblem("The provider doesn't have that model.");
        if (e instanceof Anthropic.RateLimitError) throw new ModelProblem("The provider is refusing more requests for now. Try again in a few minutes.");
        if (e instanceof Anthropic.APIConnectionError) throw new ModelProblem("Couldn't reach the provider.");
        if (e instanceof Anthropic.APIError) throw new ModelProblem(`The provider reported a problem${e.status ? ` (${e.status})` : ""}.`);
        throw e;
      }
    },
  };
}

import { checkKey, parsed, post, refused } from "./http";
import { ModelProblem, type Call, type Model, type ModelConfig, type Turn } from "./model";

interface Message {
  role: string;
  content?: string | null;
  tool_calls?: { id: string; function: { name: string; arguments: string } }[];
}

const params = (t: Turn): object[] => {
  switch (t.role) {
    case "user":
      return [{ role: "user", content: t.text }];
    case "model":
      return [t.reply.raw as object];
    case "tools":
      return t.results.map((r) => ({ role: "tool", tool_call_id: r.id, content: r.text }));
  }
};

/** Some models put their reasoning first, in with the answer. It still goes back to them, but isn't part of what they said. */
const spoken = (text: string): string => text.replace(/^\s*<think>[\s\S]*?<\/think>\s*/, "");

/** Any provider with the widely copied "chat completions" API, including servers of your own such as Ollama, vLLM or llama.cpp. */
export function compatible(config: ModelConfig, fetch: typeof globalThis.fetch = globalThis.fetch): Model {
  checkKey(config);
  return {
    async next({ system, tools, turns }, signal) {
      const res = await post(
        config,
        "/chat/completions",
        {
          model: config.model,
          stream: false,
          messages: [{ role: "system", content: system }, ...turns.flatMap(params)],
          tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input } })),
        },
        fetch,
        signal,
        AbortSignal.timeout(5 * 60_000),
      );
      if (!res.ok) {
        void res.body?.cancel();
        throw refused(res.status);
      }
      const body = (await res.json().catch(() => null)) as { choices?: { message?: Message; finish_reason?: string }[] } | null;
      const choice = body?.choices?.[0];
      const message = choice?.message;
      if (!message) throw new ModelProblem("The provider's answer couldn't be read.");
      const why = choice.finish_reason;
      const cut = why === "length";
      const asked = message.tool_calls ?? [];
      return {
        text: spoken(message.content ?? ""),
        calls: cut || why === "content_filter" ? [] : asked.map((c): Call => ({ id: c.id, name: c.function.name, input: parsed(c.function.arguments || "{}") })),
        // Some servers say "stop" even when they want a tool used.
        end: cut ? "cut" : why === "content_filter" ? "refused" : asked.length ? "tools" : "done",
        raw: message,
      };
    },
  };
}

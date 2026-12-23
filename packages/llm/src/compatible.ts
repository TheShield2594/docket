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

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** Any server with the widely copied "chat completions" API, such as Ollama, vLLM or llama.cpp, on your own machines or not. */
export function compatible({ baseUrl, model, apiKey }: ModelConfig, fetch: typeof globalThis.fetch = globalThis.fetch): Model {
  if (!baseUrl) throw new ModelProblem("The assistant needs the address of its provider.");
  const url = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
  return {
    async next({ system, tools, turns }, signal) {
      const limit = AbortSignal.timeout(5 * 60_000);
      let res: Response;
      try {
        res = await fetch(url, {
          method: "POST",
          // Following one could take what's sent somewhere nobody chose.
          redirect: "error",
          headers: { "content-type": "application/json", ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
          body: JSON.stringify({
            model,
            stream: false,
            messages: [{ role: "system", content: system }, ...turns.flatMap(params)],
            tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input } })),
          }),
          signal: signal ? AbortSignal.any([signal, limit]) : limit,
        });
      } catch (e) {
        if (signal?.aborted) throw e;
        throw new ModelProblem(limit.aborted ? "The provider took too long to answer." : "Couldn't reach the provider.");
      }
      if (!res.ok) {
        void res.body?.cancel();
        if (res.status === 401 || res.status === 403) throw new ModelProblem("The provider refused the API key.");
        if (res.status === 404) throw new ModelProblem("The provider doesn't have that model, or its address is wrong.");
        if (res.status === 429) throw new ModelProblem("The provider is refusing more requests for now. Try again in a few minutes.");
        throw new ModelProblem(`The provider reported a problem (${res.status}).`);
      }
      const body = (await res.json().catch(() => null)) as { choices?: { message?: Message; finish_reason?: string }[] } | null;
      const choice = body?.choices?.[0];
      const message = choice?.message;
      if (!message) throw new ModelProblem("The provider's answer couldn't be read.");
      const why = choice.finish_reason;
      const cut = why === "length";
      const asked = message.tool_calls ?? [];
      return {
        text: message.content ?? "",
        calls: cut || why === "content_filter" ? [] : asked.map((c): Call => ({ id: c.id, name: c.function.name, input: parsed(c.function.arguments || "{}") })),
        // Some servers say "stop" even when they want a tool used.
        end: cut ? "cut" : why === "content_filter" ? "refused" : asked.length ? "tools" : "done",
        raw: message,
      };
    },
  };
}

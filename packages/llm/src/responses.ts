import { checkKey, parsed, post, refused, unreachable } from "./http";
import { ModelProblem, type Call, type Model, type ModelConfig, type Turn } from "./model";

interface Item {
  type: string;
  content?: { type: string; text?: string }[];
  call_id?: string;
  name?: string;
  arguments?: string;
}
interface Event {
  type?: string;
  code?: string;
  item?: Item;
  response?: { output?: Item[]; error?: { code?: string } | null; incomplete_details?: { reason?: string } | null };
}

const params = (t: Turn): object[] => {
  switch (t.role) {
    case "user":
      return [{ type: "message", role: "user", content: t.text }];
    case "model":
      return t.reply.raw as object[];
    case "tools":
      return t.results.map((r) => ({ type: "function_call_output", call_id: r.id, output: r.text }));
  }
};

/** What to say about OpenAI's own error codes for people's plans. */
const PLAN: Partial<Record<string, string>> = {
  subscription_sharing_usage_limit_exceeded: "You've reached a limit of your ChatGPT plan. You can check it in ChatGPT, under Settings, Usage.",
  subscription_sharing_usage_unavailable: "OpenAI couldn't check your ChatGPT plan just now. Try again in a few minutes.",
  subscription_sharing_user_unavailable: "OpenAI couldn't check your ChatGPT plan just now. Try again in a few minutes.",
  subscription_sharing_user_not_eligible: "OpenAI doesn't allow your ChatGPT account to be used in other apps.",
};

/** The events of a stream, as they arrive. */
async function* events(body: ReadableStream<Uint8Array>): AsyncGenerator<Event> {
  const decoder = new TextDecoder();
  let rest = "";
  const read = (block: string): Event[] => {
    const data = block.split(/\r?\n/).flatMap((l) => (l.startsWith("data:") ? [l.slice(5).trimStart()] : []));
    const event = parsed(data.join("\n"));
    return event && typeof event === "object" ? [event] : [];
  };
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    const blocks = (rest + decoder.decode(chunk, { stream: true })).split(/\r?\n\r?\n/);
    rest = blocks.pop()!;
    for (const b of blocks) yield* read(b);
  }
  yield* read(rest + decoder.decode());
}

/** OpenAI's Responses API, which its newest models need for using tools. Nothing is kept at the provider between requests. */
export function responses(config: ModelConfig, fetch: typeof globalThis.fetch = globalThis.fetch): Model {
  checkKey(config);
  const plan = config.provider === "chatgpt";
  return {
    async next({ system, tools, turns }, signal) {
      const functions = tools.map((t) => ({ type: "function", name: t.name, description: t.description, parameters: t.input, strict: false }));
      const limit = AbortSignal.timeout(5 * 60_000);
      const res = await post(
        config,
        "/responses",
        {
          model: config.model,
          instructions: system,
          input: turns.flatMap(params),
          // With a ChatGPT plan, tools are only accepted in a group.
          tools: plan ? [{ type: "namespace", name: "workspace", description: "Looks things up in the workspace, and drafts changes to it.", tools: functions }] : functions,
          store: false,
          stream: true,
          // Its reasoning so far, which has to come back with the results of the tools it asked for.
          include: ["reasoning.encrypted_content"],
        },
        fetch,
        signal,
        limit,
      );
      if (!res.ok) {
        const code = plan ? ((await res.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code : undefined;
        void res.body?.cancel().catch(() => {});
        if (code && PLAN[code]) throw new ModelProblem(PLAN[code]);
        if (plan && res.status === 401) throw new ModelProblem("OpenAI no longer accepts your ChatGPT sign-in. Connect it again on the Assistant page.");
        if (plan && res.status === 403) throw new ModelProblem("OpenAI didn't allow your ChatGPT plan to be used for this.");
        throw refused(res.status);
      }
      const items: Item[] = [];
      let last: Event | undefined;
      try {
        if (res.body)
          for await (const e of events(res.body)) {
            if (e.type === "response.output_item.done" && e.item) items.push(e.item);
            if (["response.completed", "response.incomplete", "response.failed", "error"].includes(e.type ?? "")) {
              last = e;
              break;
            }
          }
      } catch (e) {
        throw unreachable(e, signal, limit);
      }
      if (!last) throw new ModelProblem("The provider's answer couldn't be read.");
      if (last.type === "response.failed" || last.type === "error") {
        const code = last.response?.error?.code ?? last.code;
        throw new ModelProblem((plan && code && PLAN[code]) || "The provider reported a problem.");
      }
      const output = last.response?.output?.length ? last.response.output : items;
      const said = output.flatMap((i) => (i.type === "message" ? (i.content ?? []) : []));
      const declined = said.some((c) => c.type === "refusal") || last.response?.incomplete_details?.reason === "content_filter";
      const early = declined || last.type === "response.incomplete";
      const calls = early ? [] : output.flatMap((i): Call[] => (i.type === "function_call" ? [{ id: i.call_id!, name: i.name!, input: parsed(i.arguments || "{}") }] : []));
      return {
        text: said.flatMap((c) => (c.type === "output_text" && c.text ? [c.text] : [])).join("\n\n"),
        calls,
        end: declined ? "refused" : early ? "cut" : calls.length ? "tools" : "done",
        raw: output,
      };
    },
  };
}

import { describe, expect, it } from "vitest";
import { createModel, ModelProblem, PROVIDER, PROVIDERS, type Request, type Turn } from "../src";

const ask: Request = { system: "Be brief.", tools: [{ name: "search", description: "Finds things.", input: { type: "object", properties: { q: { type: "string" } }, required: ["q"] } }], turns: [{ role: "user", text: "Hello" }] };

/** Answers each request with the next of `bodies`, and keeps what was sent. */
function server(...bodies: (object | number)[]) {
  const sent: { url: string; headers: Headers; body: Record<string, unknown>; redirect: RequestRedirect | undefined }[] = [];
  const fetch: typeof globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) as Record<string, unknown>, redirect: init?.redirect });
    const next = bodies.shift()!;
    return typeof next === "number" ? new Response("secret detail from the provider", { status: next }) : Response.json(next);
  };
  return { sent, fetch };
}

describe("Claude", () => {
  const config = { provider: "anthropic", model: "claude-opus-5-6", apiKey: "k" } as const;
  const message = (stop_reason: string, content: object[]) => ({ id: "msg", type: "message", role: "assistant", model: config.model, stop_reason, content, usage: { input_tokens: 1, output_tokens: 1 } });
  const thinking = { type: "thinking", thinking: "", signature: "sig" };
  const use = { type: "tool_use", id: "t1", name: "search", input: { q: "x" } };

  it("sends back what the model said unchanged, with every result in one turn", async () => {
    const { sent, fetch } = server(message("tool_use", [thinking, use, { ...use, id: "t2" }]), message("end_turn", [{ type: "text", text: "Done." }]));
    const model = createModel(config, fetch);
    const reply = await model.next(ask);
    expect(reply).toMatchObject({ end: "tools", calls: [{ id: "t1", name: "search", input: { q: "x" } }, { id: "t2" }] });
    const turns: Turn[] = [...ask.turns, { role: "model", reply }, { role: "tools", results: [{ id: "t1", text: "a" }, { id: "t2", text: "b", failed: true }] }];
    expect(await model.next({ ...ask, turns })).toMatchObject({ end: "done", text: "Done.", calls: [] });
    expect(sent[0]!.url).toMatch(/^https:\/\/api\.anthropic\.com\/v1\/messages/);
    expect(sent[0]!.headers.get("authorization")).toBe("Bearer k");
    const messages = sent[1]!.body.messages as { role: string; content: unknown }[];
    expect(messages).toHaveLength(3);
    expect(messages[1]).toEqual({ role: "assistant", content: [thinking, use, { ...use, id: "t2" }] });
    expect(messages[2]).toMatchObject({ role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "a" }, { tool_use_id: "t2", is_error: true }] });
  });

  it("runs nothing from a reply that stopped early", async () => {
    for (const [why, end] of [["max_tokens", "cut"], ["refusal", "refused"], ["schema_enforcement_failed", "cut"], ["pause_turn", "more"]] as const) expect(await createModel(config, server(message(why, [use])).fetch).next(ask)).toMatchObject({ end, calls: [] });
  });

  it("says what went wrong without passing on what the provider wrote", async () => {
    await expect(createModel(config, server(401).fetch).next(ask)).rejects.toThrow(new ModelProblem("The provider refused the API key."));
    await expect(createModel(config, server(404).fetch).next(ask)).rejects.toThrow(/doesn't have that model/);
    expect(() => createModel({ ...config, apiKey: undefined })).toThrow(ModelProblem);
  });
});

describe("a self-hosted model", () => {
  const config = { provider: "compatible", model: "local", baseUrl: "http://models.internal:11434/v1/" } as const;
  const choice = (finish_reason: string, message: object) => ({ choices: [{ finish_reason, message: { role: "assistant", content: null, ...message } }] });
  const calls = [{ id: "c1", type: "function", function: { name: "search", arguments: '{"q":"x"}' } }, { id: "c2", type: "function", function: { name: "search", arguments: "{oops" } }];

  it("speaks the common API, and only to the address given", async () => {
    const { sent, fetch } = server(choice("stop", { tool_calls: calls }), choice("stop", { content: "Done." }));
    const model = createModel(config, fetch);
    const reply = await model.next(ask);
    expect(reply).toMatchObject({ end: "tools", calls: [{ id: "c1", input: { q: "x" } }, { id: "c2", input: undefined }] });
    expect(await model.next({ ...ask, turns: [...ask.turns, { role: "model", reply }, { role: "tools", results: [{ id: "c1", text: "a" }, { id: "c2", text: "b" }] }] })).toMatchObject({ end: "done", text: "Done." });
    expect(sent.map((s) => [s.url, s.redirect, s.headers.get("authorization")])).toEqual(Array(2).fill(["http://models.internal:11434/v1/chat/completions", "error", null]));
    expect((sent[1]!.body.messages as { role: string }[]).map((m) => m.role)).toEqual(["system", "user", "assistant", "tool", "tool"]);
  });

  it("leaves reasoning out of the answer, but gives it back to the model", async () => {
    const content = "<think>\nHmm.\n</think>\n\nDone.";
    const reply = await createModel(config, server(choice("stop", { content })).fetch).next(ask);
    expect(reply).toMatchObject({ text: "Done.", raw: { content } });
    expect(await createModel(config, server(choice("stop", { content: "Write <think>x</think>" })).fetch).next(ask)).toMatchObject({ text: "Write <think>x</think>" });
  });

  it("runs nothing from a reply that stopped early, and reports problems plainly", async () => {
    expect(await createModel(config, server(choice("length", { tool_calls: calls })).fetch).next(ask)).toMatchObject({ end: "cut", calls: [] });
    await expect(createModel(config, server(500).fetch).next(ask)).rejects.toThrow("The provider reported a problem (500).");
    await expect(createModel(config, server({}).fetch).next(ask)).rejects.toThrow("couldn't be read");
    await expect(createModel(config, () => Promise.reject(new TypeError("no"))).next(ask)).rejects.toThrow("Couldn't reach the provider.");
  });
});

/** Answers with a stream, cut into awkward pieces. */
function streamed(...answers: { type: string }[][]) {
  const sent: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
  const fetch: typeof globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    const bytes = new TextEncoder().encode(answers.shift()!.map((e) => `event: ${e.type}\r\ndata: ${JSON.stringify(e)}\r\n\r\n`).join(""));
    return new Response(new ReadableStream({ start: (c) => (Array.from({ length: Math.ceil(bytes.length / 7) }, (_, i) => c.enqueue(bytes.slice(i * 7, i * 7 + 7))), c.close()) }));
  };
  return { sent, fetch };
}

describe("OpenAI's Responses API", () => {
  const config = { provider: "openai", model: "gpt", apiKey: "k" } as const;
  const reasoning = { type: "reasoning", id: "r1", encrypted_content: "sealed", summary: [] };
  const call = { type: "function_call", call_id: "c1", name: "search", arguments: '{"q":"é"}' };
  const says = (text: string) => ({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
  const completed = (...output: object[]) => ({ type: "response.completed", response: { output } });

  it("sends back what the model said unchanged, and keeps nothing at the provider", async () => {
    const { sent, fetch } = streamed([{ type: "response.created" }, completed(reasoning, call)], [completed(says("Done."))]);
    const model = createModel(config, fetch);
    const reply = await model.next(ask);
    expect(reply).toMatchObject({ end: "tools", calls: [{ id: "c1", name: "search", input: { q: "é" } }] });
    expect(await model.next({ ...ask, turns: [...ask.turns, { role: "model", reply }, { role: "tools", results: [{ id: "c1", text: "a" }] }] })).toMatchObject({ end: "done", text: "Done." });
    expect(sent[0]!.url).toBe("https://api.openai.com/v1/responses");
    expect(sent[0]!.body).toMatchObject({ store: false, stream: true, instructions: "Be brief.", tools: [{ type: "function", name: "search" }] });
    expect(sent[1]!.body.input).toEqual([{ type: "message", role: "user", content: "Hello" }, reasoning, call, { type: "function_call_output", call_id: "c1", output: "a" }]);
  });

  it("groups its tools for a ChatGPT plan, and reads items sent only one by one", async () => {
    const { sent, fetch } = streamed([{ type: "response.output_item.done", item: { ...call, namespace: "workspace" } } as { type: string }, completed()]);
    expect(await createModel({ ...config, provider: "chatgpt" }, fetch).next(ask)).toMatchObject({ end: "tools", calls: [{ name: "search" }] });
    expect(sent[0]!.body.tools).toMatchObject([{ type: "namespace", tools: [{ type: "function", name: "search" }] }]);
  });

  it("runs nothing from a reply that stopped early, and explains problems", async () => {
    const next = (provider: "openai" | "chatgpt", ...e: { type: string }[]) => createModel({ ...config, provider }, streamed(e).fetch).next(ask);
    const incomplete = (reason: string) => ({ type: "response.incomplete", response: { output: [call], incomplete_details: { reason } } });
    expect(await next("openai", incomplete("max_output_tokens"))).toMatchObject({ end: "cut", calls: [] });
    expect(await next("openai", incomplete("content_filter"))).toMatchObject({ end: "refused", calls: [] });
    expect(await next("openai", completed({ type: "message", content: [{ type: "refusal", refusal: "No" }] }))).toMatchObject({ end: "refused" });
    await expect(next("openai", { type: "response.created" })).rejects.toThrow("couldn't be read");
    const failed = { type: "response.failed", response: { error: { code: "subscription_sharing_usage_limit_exceeded", message: "secret" } } };
    await expect(next("chatgpt", failed)).rejects.toThrow("limit of your ChatGPT plan");
    await expect(next("openai", failed)).rejects.toThrow(new ModelProblem("The provider reported a problem."));
    await expect(createModel({ ...config, provider: "chatgpt" }, server(401).fetch).next(ask)).rejects.toThrow("Connect it again");
    await expect(createModel(config, server(401).fetch).next(ask)).rejects.toThrow("refused the API key");
  });
});

describe("built-in providers", () => {
  it("are only spoken to at their own address, and need a key", async () => {
    for (const provider of PROVIDERS) {
      const { url, api } = PROVIDER[provider];
      if (!url) continue;
      expect(() => createModel({ provider, model: "m" })).toThrow(ModelProblem);
      const { sent, fetch } = server(401);
      await expect(createModel({ provider, model: "m", apiKey: "k", baseUrl: "http://elsewhere.test" }, fetch).next(ask)).rejects.toThrow(ModelProblem);
      const path = { messages: "/v1/messages", responses: "/responses", chat: "/chat/completions" }[api];
      expect(sent[0]!.url.split("?")[0]).toBe(url + path);
    }
  });

  it("tell only OpenCode which requests belong together", async () => {
    for (const [provider, session] of [["opencode-go", "run1"], ["opencode", "run1"], ["openrouter", null]] as const) {
      const { sent, fetch } = server(401);
      await expect(createModel({ provider, model: "m", apiKey: "k", conversation: "run1" }, fetch).next(ask)).rejects.toThrow();
      expect(sent[0]!.headers.get("x-opencode-session")).toBe(session);
    }
  });
});

import { currentSession, live } from "@/lib/platform";

export const dynamic = "force-dynamic";

/** Server-sent events: what changed, as IDs only. Pages then re-read what they're allowed to see. */
export async function GET(request: Request) {
  const session = await currentSession();
  if (!session) return new Response("Sign in to continue.", { status: 401 });
  const encoder = new TextEncoder();
  let stop = () => {};
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (text: string) => {
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          stop();
        }
      };
      const unsubscribe = await live().subscribe(session, (e) => send(`data: ${JSON.stringify(e)}\n\n`));
      const beat = setInterval(() => send(": still here\n\n"), 25_000);
      stop = () => {
        clearInterval(beat);
        unsubscribe();
        stop = () => {};
        try {
          controller.close();
        } catch {
          // Already closed by the browser.
        }
      };
      if (request.signal.aborted) return stop();
      request.signal.addEventListener("abort", () => stop());
      send("retry: 2000\n\n");
    },
    cancel: () => stop(),
  });
  return new Response(body, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" } });
}

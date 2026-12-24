import "server-only";

/**
 * A server-sent event stream. `start` is given a way to send and a way to end it, and
 * returns what to do when it's over. `beat` runs every 25 seconds, before the empty
 * line that keeps the connection open.
 */
export function eventStream(request: Request, start: (send: (text: string) => void, stop: () => void) => Promise<() => void>, beat?: () => Promise<void> | void): Response {
  const encoder = new TextEncoder();
  let stop = () => {};
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      let over = false;
      let undo = () => {};
      let timer: ReturnType<typeof setInterval> | undefined;
      stop = () => {
        if (over) return;
        over = true;
        clearInterval(timer);
        undo();
        try {
          controller.close();
        } catch {
          // Already closed by the browser.
        }
      };
      const send = (text: string) => {
        if (over) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          stop();
        }
      };
      request.signal.addEventListener("abort", () => stop());
      undo = await start(send, () => stop());
      // It may have ended while that was going on.
      if (over || request.signal.aborted) {
        stop();
        return undo();
      }
      timer = setInterval(() => void Promise.resolve(beat?.()).then(() => send(": still here\n\n"), () => stop()), 25_000);
      send("retry: 2000\n\n");
    },
    cancel: () => stop(),
  });
  return new Response(body, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" } });
}

import { docketMail } from "@/lib/platform";

/** Turning off emails from a link in one. Opening it only asks: mail programs open links by themselves. */
const headers = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const page = (title: string, body: string, status = 200) =>
  new Response(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title><style>body{font:1rem/1.5 system-ui,sans-serif;max-width:36rem;margin:15vh auto;padding:0 1rem}button{font:inherit;padding:.6rem 1rem}</style></head><body><main><h1>${esc(title)}</h1>${body}</main></body></html>`, { status, headers });
const wrong = () => page("This link doesn't work", "<p>It may be incomplete. Copy all of it from the email.</p>", 404);
const tokenOf = (request: Request) => new URL(request.url).searchParams.get("t") ?? "";

export async function GET(request: Request) {
  const what = await docketMail()?.describeOff(tokenOf(request));
  return what ? page("Stop these emails?", `<p>You'll get no more ${esc(what)}.</p><form method="post"><button>Stop these emails</button></form>`) : wrong();
}

/** From the button, or from the mail program itself (RFC 8058). */
export async function POST(request: Request) {
  return (await docketMail()?.turnOff(tokenOf(request))) ? page("Turned off", "<p>You won't get those emails any more. You can turn them on again in Docket.</p>") : wrong();
}

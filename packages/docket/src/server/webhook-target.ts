/**
 * Sending a webhook without letting it reach what it shouldn't: a form's
 * editor chooses the address, and this server may be able to reach things they
 * can't, such as a database or a cloud provider's metadata service.
 */
import { checkTarget, guardedLookup, TargetError, type Resolve, type TargetRules } from "@platform/core/target";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

export { checkTarget, isPublicAddress, TargetError, type Resolve, type TargetRules } from "@platform/core/target";

/** The settings whoever runs the server gave, in `ALLOW_HTTP_WEBHOOKS` and `WEBHOOK_ALLOWED_HOSTS`. */
export const targetRulesFromEnv = (env: Record<string, string | undefined>): TargetRules => ({
  allowHttp: env.ALLOW_HTTP_WEBHOOKS === "1" || env.ALLOW_HTTP_WEBHOOKS === "true",
  allowed: (env.WEBHOOK_ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean),
});

export interface Sent {
  /** The answer's status, or null if there was none. */
  status: number | null;
  ms: number;
  error: string | null;
}

const WHY: Record<string, string> = {
  ENOTFOUND: "There's no such server.",
  EAI_AGAIN: "The server's name couldn't be looked up.",
  ECONNREFUSED: "The server refused the connection.",
  ECONNRESET: "The server closed the connection.",
  EHOSTUNREACH: "The server can't be reached.",
  ENETUNREACH: "The server can't be reached.",
  ETIMEDOUT: "The server didn't answer in time.",
};

/** Posts to the address once. Never throws. Follows no redirects, and reads none of the answer but its status. */
export function post(url: string, headers: Record<string, string>, body: string, rules: TargetRules, { timeoutMs = 10_000, resolve }: { timeoutMs?: number; resolve?: Resolve | undefined } = {}): Promise<Sent> {
  const began = Date.now();
  return new Promise((done) => {
    const finish = (status: number | null, error: string | null) => done({ status, ms: Date.now() - began, error });
    let target: URL;
    try {
      target = checkTarget(url, rules);
    } catch (e) {
      return finish(null, (e as Error).message);
    }
    const send = target.protocol === "https:" ? httpsRequest : httpRequest;
    const payload = Buffer.from(body, "utf8");
    const req = send(target, { method: "POST", agent: false, lookup: guardedLookup(target, rules, resolve), headers: { ...headers, "content-type": "application/json; charset=utf-8", "content-length": payload.length, "user-agent": "Docket-Webhooks" } }, (res) => {
      clearTimeout(timer);
      const status = res.statusCode!;
      finish(status, status >= 200 && status < 300 ? null : status >= 300 && status < 400 ? "It answered with a redirect, which isn't followed." : `It answered with ${status}.`);
      res.destroy();
    });
    // From start to finish, however slowly it trickles.
    const timer = setTimeout(() => req.destroy(new TargetError(`It didn't answer within ${timeoutMs / 1000} seconds.`)), timeoutMs);
    req.on("error", (e: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      finish(null, e instanceof TargetError ? e.message : (WHY[e.code ?? ""] ?? (/CERT|TLS|SSL/i.test(`${e.code} ${e.message}`) ? "Its certificate isn't valid, or it doesn't speak HTTPS." : "The connection failed.")));
    });
    req.end(payload);
  });
}

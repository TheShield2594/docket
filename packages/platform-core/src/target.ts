/**
 * Reaching addresses people chose without reaching what they shouldn't: this server
 * may be able to get at things they can't, such as a database or a cloud provider's
 * metadata service.
 */
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";

export interface TargetRules {
  /** For trying things out: also allow http://. */
  allowHttp?: boolean | undefined;
  /** Hosts, addresses and ranges ("10.1.0.0/16") that may be reached although they're private. */
  allowed?: readonly string[] | undefined;
}

export class TargetError extends Error {
  override name = "TargetError";
}

const PRIVATE = new BlockList();
for (const range of [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/3",
])
  addRange(PRIVATE, range);
/** IPv6 that goes out to the internet, less the parts of it that carry an IPv4 address or are for examples. */
const PUBLIC6 = new BlockList();
addRange(PUBLIC6, "2000::/3");
const NOT_PUBLIC6 = new BlockList();
for (const range of ["2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20"]) addRange(NOT_PUBLIC6, range);

function addRange(list: BlockList, range: string) {
  const [net = "", bits] = range.split("/");
  const v = isIP(net);
  if (v) list.addSubnet(net, bits === undefined ? (v === 4 ? 32 : 128) : Number(bits), v === 4 ? "ipv4" : "ipv6");
}

/** Whether an address is on the public internet. */
export function isPublicAddress(address: string): boolean {
  const v = isIP(address);
  if (v === 4) return !PRIVATE.check(address, "ipv4");
  return v === 6 && PUBLIC6.check(address, "ipv6") && !NOT_PUBLIC6.check(address, "ipv6");
}

const bare = (hostname: string) => hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();

function reachable(address: string, host: string, { allowed = [] }: TargetRules): boolean {
  if (isPublicAddress(address) || allowed.includes(host)) return true;
  const list = new BlockList();
  for (const a of allowed) addRange(list, a);
  return list.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");
}

const REFUSED = "That address is on a private network, so it isn't allowed. Whoever runs this server can allow it.";

/** Checks what can be told from the address alone. Where its name leads is checked each time it's used. */
export function checkTarget(url: string, rules: TargetRules): URL {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    throw new TargetError("That isn't a web address. It should start with https://.");
  }
  if (u.protocol !== "https:" && !(rules.allowHttp && u.protocol === "http:")) throw new TargetError("The address has to start with https://.");
  if (u.username || u.password) throw new TargetError("Leave out the name and password. Check the signature instead.");
  if (u.href.length > 2000) throw new TargetError("That address is too long.");
  const host = bare(u.hostname);
  const known = isIP(host) ? host : host === "localhost" || host.endsWith(".localhost") ? "127.0.0.1" : null;
  if (known && !reachable(known, host, rules)) throw new TargetError(REFUSED);
  u.hash = "";
  return u;
}

/** The part of `dns.lookup` that's used, so that tests can decide what names lead to. */
export type Resolve = (host: string, options: { all: true }, done: (e: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void) => void;

/** Looks a name up for a connection to `target`. Checked as it's made, and that very address used, so a name can't lead somewhere else in between. */
export function guardedLookup(target: URL, rules: TargetRules, resolve: Resolve = dnsLookup as Resolve): LookupFunction {
  const host = bare(target.hostname);
  return ((name: string, options: { all?: boolean }, cb: (e: Error | null, a?: unknown, family?: number) => void) =>
    resolve(name, { all: true }, (e, found) => {
      if (e) return cb(e);
      if (!found.length || !found.every((a) => reachable(a.address, host, rules))) return cb(new TargetError(REFUSED));
      if (options.all) cb(null, found);
      else cb(null, found[0]!.address, found[0]!.family);
    })) as unknown as LookupFunction;
}

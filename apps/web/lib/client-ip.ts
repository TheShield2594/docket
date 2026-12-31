/**
 * The visitor's address, from what the proxies in front of the platform say. Each adds the address
 * it was asked from to the end, so only the last entries are true: anyone can send some of their own
 * before those. `trusted` is how many proxies there are, 1 unless TRUSTED_PROXIES says otherwise.
 */
export function clientIp(forwardedFor: string | null, trusted?: string): string {
  const said = (forwardedFor ?? "").split(",").flatMap((x) => x.trim() || []);
  const proxies = Math.max(1, Number.parseInt(trusted ?? "", 10) || 1);
  return said.at(-proxies) ?? said[0] ?? "unknown";
}

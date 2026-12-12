/**
 * Browser side of the proof-of-work challenge (see server/spam.ts). Uses Web
 * Crypto, yields to the page every few hundred hashes so typing never stutters,
 * and can be cancelled.
 */
export interface ChallengeInput {
  algorithm: "SHA-256";
  challenge: string;
  salt: string;
  maxNumber: number;
  signature: string;
}

const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

export async function solveChallenge(
  c: ChallengeInput,
  { signal, subtle = globalThis.crypto.subtle }: { signal?: AbortSignal; subtle?: SubtleCrypto } = {},
): Promise<{ challenge: string; salt: string; signature: string; number: number } | null> {
  const encoder = new TextEncoder();
  for (let n = 0; n <= c.maxNumber; n++) {
    if (signal?.aborted) return null;
    if (hex(await subtle.digest("SHA-256", encoder.encode(`${c.salt}${n}`))) === c.challenge) {
      return { challenge: c.challenge, salt: c.salt, signature: c.signature, number: n };
    }
    if (n % 500 === 499) await new Promise((r) => setTimeout(r, 0));
  }
  return null;
}

/** Zip files: writing one as it's sent, and reading the ones Office documents are. Nothing is ever written to disk. */
import { pipeline, Readable } from "node:stream";
import { crc32, createDeflateRaw, inflateRawSync } from "node:zlib";

export interface ZipEntry {
  /** With slashes between folders. */
  path: string;
  at: Date;
  /** Null when it's gone by the time it's needed. It's then left out. */
  open: () => Promise<Readable | Uint8Array | null>;
}

const UTF8 = 0x800;
const SIZES_AFTER = 0x8;
const MOST = 0xffff_ffff;

function dosTime(d: Date): number {
  const year = Math.min(127, Math.max(0, d.getUTCFullYear() - 1980));
  return (((year << 25) | ((d.getUTCMonth() + 1) << 21) | (d.getUTCDate() << 16) | (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1)) >>> 0);
}

/** A zip of these, piece by piece. One file is read at a time. */
export async function* zip(entries: AsyncIterable<ZipEntry> | Iterable<ZipEntry>): AsyncGenerator<Uint8Array> {
  const index: Buffer[] = [];
  let offset = 0;
  const sent = (b: Buffer) => ((offset += b.length), b);
  for await (const e of entries) {
    const from = await e.open();
    if (!from) continue;
    try {
      const name = Buffer.from(e.path, "utf8");
      const start = offset;
      const head = Buffer.alloc(30);
      head.writeUInt32LE(0x04034b50, 0);
      head.writeUInt16LE(20, 4);
      head.writeUInt16LE(UTF8 | SIZES_AFTER, 6);
      head.writeUInt16LE(8, 8);
      head.writeUInt32LE(dosTime(e.at), 10);
      head.writeUInt16LE(name.length, 26);
      yield sent(Buffer.concat([head, name]));
      let crc = 0;
      let size = 0;
      let packed = 0;
      const deflate = createDeflateRaw({ level: 1 });
      // Whichever end stops first, such as someone cancelling a download, the other is let go of too.
      pipeline(
        from instanceof Uint8Array ? Readable.from([from]) : from,
        async function* (parts: AsyncIterable<Uint8Array>) {
          for await (const b of parts) {
            crc = crc32(b, crc);
            size += b.byteLength;
            yield b;
          }
        },
        deflate,
        () => {},
      );
      for await (const part of deflate) {
        packed += (part as Buffer).length;
        yield sent(part as Buffer);
      }
      if (size > MOST || offset > MOST) throw new Error("That's too much for one zip file.");
      const after = Buffer.alloc(16);
      after.writeUInt32LE(0x08074b50, 0);
      after.writeUInt32LE(crc, 4);
      after.writeUInt32LE(packed, 8);
      after.writeUInt32LE(size, 12);
      yield sent(after);
      const entry = Buffer.alloc(46);
      entry.writeUInt32LE(0x02014b50, 0);
      entry.writeUInt16LE(20, 4);
      head.copy(entry, 6, 4, 14);
      entry.writeUInt32LE(crc, 16);
      entry.writeUInt32LE(packed, 20);
      entry.writeUInt32LE(size, 24);
      entry.writeUInt16LE(name.length, 28);
      entry.writeUInt32LE(start, 42);
      index.push(entry, name);
    } finally {
      // Whoever wants the zip may stop before any of this file was read.
      if (!(from instanceof Uint8Array)) from.destroy();
    }
  }
  const list = Buffer.concat(index);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(index.length / 2, 8);
  end.writeUInt16LE(index.length / 2, 10);
  end.writeUInt32LE(list.length, 12);
  end.writeUInt32LE(offset, 16);
  yield list;
  yield end;
}

/** How much one part of a zip may unpack to. A small file can claim to hold a very large one. */
const PART_MOST = 20_000_000;
const ALL_MOST = 60_000_000;
const PARTS_MOST = 10_000;

/** The parts of a zip by name, unpacked when asked for. Null if it isn't one, or not one we can read. */
export function unzip(bytes: Uint8Array): { names: string[]; read: (name: string) => string | null } | null {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = b.length - 22; i >= 0 && i >= b.length - 65_557; i--)
    if (b.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  if (end < 0) return null;
  const count = b.readUInt16LE(end + 10);
  const parts = new Map<string, { method: number; packed: number; at: number }>();
  if (count > PARTS_MOST) return null;
  let at = b.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    if (at + 46 > b.length || b.readUInt32LE(at) !== 0x02014b50) return null;
    const [name, extra, note] = [b.readUInt16LE(at + 28), b.readUInt16LE(at + 30), b.readUInt16LE(at + 32)];
    // Locked with a password.
    if (b.readUInt16LE(at + 8) & 1) return null;
    parts.set(b.toString("utf8", at + 46, at + 46 + name), { method: b.readUInt16LE(at + 10), packed: b.readUInt32LE(at + 20), at: b.readUInt32LE(at + 42) });
    at += 46 + name + extra + note;
  }
  let left = ALL_MOST;
  return {
    names: [...parts.keys()],
    read(name) {
      const p = parts.get(name);
      if (!p || p.at + 30 > b.length || b.readUInt32LE(p.at) !== 0x04034b50) return null;
      const from = p.at + 30 + b.readUInt16LE(p.at + 26) + b.readUInt16LE(p.at + 28);
      const data = b.subarray(from, from + p.packed);
      try {
        const most = Math.min(PART_MOST, left);
        if (most <= 0 || (p.method !== 0 && p.method !== 8) || (p.method === 0 && data.length > most)) return null;
        const out = p.method === 0 ? data : inflateRawSync(data, { maxOutputLength: most });
        left -= out.length;
        return out.toString("utf8");
      } catch {
        return null;
      }
    },
  };
}

import { createReadStream } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { ObjectMeta, Storage } from "./index";
import { assertKey, createSigner, type SignerOptions } from "./sign";

export interface LocalStorageOptions extends SignerOptions {
  root: string;
}

/** Files in a folder on this machine. */
export function createLocalStorage(options: LocalStorageOptions): Storage {
  const root = resolve(options.root);
  const pathOf = (key: string) => {
    assertKey(key);
    const path = resolve(join(root, key));
    /* v8 ignore next -- the key pattern already rules this out; kept as a second lock */
    if (!path.startsWith(root + sep)) throw new Error("Storage key escapes the storage folder.");
    return path;
  };
  const metaPath = (key: string) => `${pathOf(key)}${META}`;

  return {
    async putObject(key, body, meta) {
      const path = pathOf(key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, body);
      await writeFile(metaPath(key), JSON.stringify(meta));
    },

    async getObject(key) {
      const path = pathOf(key);
      try {
        await stat(path);
      } catch {
        return null;
      }
      const meta = JSON.parse(await readFile(metaPath(key), "utf8")) as ObjectMeta;
      return { body: createReadStream(path), meta };
    },

    async deleteObject(key) {
      await rm(pathOf(key), { force: true });
      await rm(metaPath(key), { force: true });
    },

    ...createSigner(options),
  };
}

const META = ".meta.json";

/** Every key in a storage folder. */
export async function localKeys(folder: string): Promise<string[]> {
  const root = resolve(folder);
  const all = await readdir(root, { recursive: true, withFileTypes: true });
  return all
    .filter((f) => f.isFile() && f.name.endsWith(META))
    .map((f) => relative(root, join(f.parentPath, f.name.slice(0, -META.length))).split(sep).join("/"))
    .sort();
}

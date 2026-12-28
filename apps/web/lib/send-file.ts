/** Uploading from the page. Files are sent as they are, one request each. */
export interface Uploaded {
  id: string;
  name: string;
  overLimit: boolean;
}

export async function sendFile<T = Uploaded>(url: string, file: File): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", body: file, headers: { "Content-Type": "application/octet-stream" } });
  } catch {
    throw new Error("Couldn't reach the server. Check your connection and try again.");
  }
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `“${file.name}” couldn't be uploaded.`);
  return body;
}
/** The same, saying how much has gone, from 0 to 1. `fetch` can't tell. */
export function sendFileSlowly<T>(url: string, file: File, onProgress: (done: number) => void, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("POST", url);
    x.setRequestHeader("Content-Type", "application/octet-stream");
    x.responseType = "json";
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onerror = () => reject(new Error("Couldn't reach the server. Check your connection and try again."));
    x.onabort = () => reject(new Error("Stopped."));
    x.onload = () => {
      const body = (x.response ?? {}) as T & { error?: string };
      if (x.status >= 200 && x.status < 300) resolve(body);
      else reject(new Error(body.error ?? `“${file.name}” couldn't be uploaded.`));
    };
    signal.addEventListener("abort", () => x.abort());
    x.send(file);
  });
}
/** `where` is `folder=<id>` or `home=<shared, private or a channel's ID>` or `note=<id>` or `database=<id>`. */
export const uploadUrl = (name: string, where: Record<string, string>): string => `/api/files?${new URLSearchParams({ name, ...where })}`;

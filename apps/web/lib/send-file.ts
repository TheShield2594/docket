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
/** `where` is `folder=<id>` or `home=<shared, private or a channel's ID>` or `note=<id>`. */
export const uploadUrl = (name: string, where: Record<string, string>): string => `/api/files?${new URLSearchParams({ name, ...where })}`;

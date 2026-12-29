import { pictureSize } from "@/lib/canvas-geometry";
import { sendFile, uploadUrl } from "@/lib/send-file";

/** Kinds of picture that go on the board as themselves. */
export const PICTURES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
export type Added = { type: "image"; ref: string; w: number; h: number; text: string } | { type: "card"; kind: "file"; ref: string };

/** Uploads something for a canvas: a picture to be shown on it, or any other file to have a card. */
export async function addFile(canvasId: string, file: File): Promise<Added> {
  if (!PICTURES.includes(file.type)) return { type: "card", kind: "file", ref: (await sendFile(uploadUrl(file.name, { note: canvasId }), file)).id };
  const picture = await createImageBitmap(file).catch(() => {
    throw new Error(`“${file.name}” isn't a picture that can be read.`);
  });
  const size = pictureSize(picture.width, picture.height);
  picture.close();
  const { id } = await sendFile<{ id: string }>(`/api/canvas/${canvasId}/images`, file);
  // Pasted pictures are all called the same, which says nothing about them.
  const name = file.name.replace(/\.[^.]+$/, "");
  return { type: "image", ref: id, ...size, text: name === "image" ? "" : name.slice(0, 200) };
}

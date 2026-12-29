/** Pictures of people. They're cropped and made small in the browser, which also leaves out where a photo was taken. */
export const PICTURE_SIDE = 256;
export const PICTURE_MAX = 1_000_000;
export const PICTURE_TYPES = ["image/jpeg", "image/png", "image/webp"];

export const isPicture = (id: string): boolean => /^pic_\w{8,64}$/.test(id);
export const pictureKey = (id: string): string => `people/${id}`;
export const pictureUrl = (id: string): string => `/api/people/picture/${id}`;

/** Up to two letters for someone with no picture. */
export const initials = (name: string): string =>
  name
    .trim()
    .split(/\s+/)
    .map((w) => [...w][0] ?? "")
    .slice(0, 2)
    .join("")
    .toUpperCase();

/** Cursor colours. Each is over 4.5:1 with the dark name label on it. Amber is kept for "new". */
export const COLOURS = ["#7fb3e8", "#8fd0a5", "#d9a3d6", "#e59a8c", "#b9b4f0", "#8ccfd1"];
export const colourOf = (id: string) => COLOURS[[...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % COLOURS.length]!;

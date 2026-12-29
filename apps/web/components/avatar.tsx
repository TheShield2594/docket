import { initials, pictureUrl } from "@/lib/picture";

/** Someone's picture, or their initials. Always beside their name, so it says nothing to a screen reader. */
export function Avatar({ name, picture, size = 24 }: { name: string; picture?: string | undefined; size?: number }) {
  const box = { width: size, height: size, fontSize: Math.round(size * 0.4) };
  return picture ? <img className="avatar" src={pictureUrl(picture)} alt="" style={box} width={size} height={size} /> : (
    <span className="avatar" aria-hidden="true" style={box}>
      {initials(name)}
    </span>
  );
}

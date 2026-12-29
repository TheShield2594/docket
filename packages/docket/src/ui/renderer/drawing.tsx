import { SIGNATURE_SIZE } from "../../schema/response";

/** A drawn signature. The path is checked to be plain lines before it's stored. */
export function SignatureDrawing({ path }: { path: string }) {
  return (
    <svg className="dk-drawing" viewBox={`0 0 ${SIGNATURE_SIZE.width} ${SIGNATURE_SIZE.height}`} role="img" aria-label="Drawn signature">
      <path d={path} />
    </svg>
  );
}

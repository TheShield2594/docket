/** One-line result of the last action, from the URL. */
export function Flash({ notice, error }: { notice?: string | undefined; error?: string | undefined }) {
  if (error)
    return (
      <p className="flash flash--error" role="alert">
        {error}
      </p>
    );
  if (notice)
    return (
      <p className="flash" role="status">
        {notice}
      </p>
    );
  return null;
}

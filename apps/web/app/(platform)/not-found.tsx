import Link from "next/link";

export default function NotFound() {
  return (
    <div className="page">
      <h1>Nothing here</h1>
      <p>It may have been deleted, or it&apos;s private and you haven&apos;t been given access.</p>
      <p>
        <Link href="/today">Go to today</Link>
      </p>
    </div>
  );
}

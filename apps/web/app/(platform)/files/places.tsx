export function PlaceOptions({ places }: { places: { id: string; label: string }[] }) {
  return (
    <>
      <option value="shared">Shared, at the top</option>
      <option value="private">Only me, at the top</option>
      {places.map((p) => (
        <option key={p.id} value={p.id}>
          {p.label}
        </option>
      ))}
    </>
  );
}

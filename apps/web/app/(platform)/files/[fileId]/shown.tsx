import type { FileShown } from "@platform/team/server";
import { Rich } from "@/components/rich";

function Table({ rows, label }: { rows: string[][]; label: string }) {
  const [head = [], ...rest] = rows;
  const columns = [...Array(Math.max(...rows.map((r) => r.length), 0)).keys()];
  return (
    <div className="rich__table" tabIndex={0} role="region" aria-label={label}>
      <table>
        <thead>
          <tr>
            {columns.map((i) => (
              <th key={i} scope="col">
                {head[i]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rest.map((r, j) => (
            <tr key={j}>
              {columns.map((i) => (
                <td key={i}>{r[i]}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** What a file says, as words this page writes itself. */
export function Shown({ it }: { it: FileShown }) {
  return (
    <div className="shown">
      {it.kind === "text" && <pre tabIndex={0}>{it.text}</pre>}
      {/* Links to other sites show where they go, as nobody here wrote them. */}
      {it.kind === "markdown" && <Rich text={it.text} base={1} plainLinks />}
      {it.kind === "table" && (
        <div className="rich">
          <Table rows={it.rows} label="The file as a table" />
        </div>
      )}
      {it.kind === "office" && (
        <>
          <p className="note">Only the words are shown here. Download it to see how it&apos;s laid out.</p>
          {it.parts.map((p, i) => (
            <section key={i} className="rich">
              {p.title && <h2>{p.title}</h2>}
              {p.lines?.map((l, j) => <p key={j}>{l}</p>)}
              {p.rows && (p.rows.length ? <Table rows={p.rows} label={p.title ?? "Sheet"} /> : <p className="note">Nothing on this sheet.</p>)}
            </section>
          ))}
        </>
      )}
      {it.cut && <p className="note">This is only the beginning. Download the file to see the rest.</p>}
    </div>
  );
}

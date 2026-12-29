import { TRASH_DAYS } from "@platform/team/model";
import { alsoWith, canGroup, isDated, type Layout } from "@platform/team/table";
import type { Metadata } from "next";
import { Favourite } from "@/components/favourite";
import { ActionButton, ActionForm } from "@/components/forms";
import Link from "@/components/link";
import { Linked } from "@/components/record";
import { addDays, addMonths, dayOf, monthWeeks } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { first, viewFrom, viewQuery, type Search } from "@/lib/view";
import { addRow, deleteDatabase, deleteTemplate, deleteView, moveView, renameDatabase, renameView, saveView } from "../actions";
import { Board } from "../board";
import { MonthOf } from "../month";
import { ImportCsv } from "../import";
import { Table } from "../table";
import { Timeline } from "../timeline";
import { Dates, EditField, Filters, NewField, Sorts } from "../tools";

type Props = { params: Promise<{ databaseId: string }>; searchParams: Promise<Search> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const id = (await params).databaseId;
  const [d] = (await orNotFound(team().databases.list(await requireSession()))).filter((x) => x.id === id);
  return { title: d?.name ?? "Database" };
}

export default async function DatabasePage({ params, searchParams }: Props) {
  const session = await requireSession();
  const { databaseId: id } = await params;
  const p = await searchParams;
  const tz = await timeZone();
  const today = dayOf(new Date(), tz);
  // The month a calendar shows, and the first of the three on a timeline.
  const month = /^(19|20)\d{2}-(0[1-9]|1[0-2])$/.test(first(p.at) ?? "") ? first(p.at)! : today.slice(0, 7);
  /** Kept from one layout to the next, once someone has turned to it. */
  const asked = first(p.at) === month ? month : undefined;
  const weeks = monthWeeks(month);
  const last = addDays(`${addMonths(month, 3)}-01`, -1);
  const span = { from: weeks[0]![0]!, to: last };
  const { database, views, view, config, rows, refs, total, undated, page, pages, linked } = await orNotFound(team().databases.open(session, id, { viewId: first(p.view), config: viewFrom(p), page: Number(first(p.page) ?? 1), span, today, tz }));
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const canEdit = role !== "viewer";
  const all = canEdit ? (await team().databases.choices(session)).map((d) => ({ id: d.id, name: d.name })) : [];
  const targets = canEdit ? await team().databases.targets(session, id) : {};
  const filled = canEdit ? await team().databases.filled(session, id) : {};
  const people = auth().listWorkspaceMembers(session.workspaceId).map((m) => ({ id: m.user.id, name: m.user.name }));
  const { fields } = database;
  const viewId = view?.id ?? null;
  const changed = !!first(p.layout);
  const at = (query: URLSearchParams | string) => `/databases/${id}?${query}`;
  const turn = (n: number) => {
    const q = changed ? viewQuery(config, viewId) : new URLSearchParams(viewId ? { view: viewId } : {});
    q.set("page", String(n));
    return at(q);
  };
  const dated = isDated(config.layout);
  const goTo = (m: string) => {
    const q = changed ? viewQuery(config, viewId) : new URLSearchParams(viewId ? { view: viewId } : {});
    q.set("at", m);
    return at(q);
  };
  const say = (m: string, o: Intl.DateTimeFormatOptions = { month: "long", year: "numeric" }) => new Intl.DateTimeFormat("en-GB", { ...o, timeZone: "UTC" }).format(new Date(`${m}-15T12:00:00Z`));
  const layouts: { id: Layout; name: string; when: boolean }[] = [
    { id: "table", name: "Table", when: true },
    { id: "board", name: "Board", when: fields.some(canGroup) },
    { id: "calendar", name: "Calendar", when: fields.some((f) => f.type === "date") },
    { id: "timeline", name: "Timeline", when: fields.some((f) => f.type === "date") },
  ];
  const by = fields.find((f) => f.id === config.groupBy);
  const groups = fields.filter(canGroup);

  return (
    <div className="page page--wide">
      <p className="crumb">
        <Link href="/databases" data-hotkey="u">
          Databases
        </Link>
      </p>
      <header className="bar">
        <h1>{database.name}</h1>
        <nav aria-label="Views" className="tabs">
          <Link href={`/databases/${id}`} aria-current={!view && !changed ? "page" : undefined}>
            All rows
          </Link>
          {views.map((v) => (
            <Link key={v.id} href={at(`view=${v.id}`)} aria-current={v.id === viewId ? "page" : undefined}>
              {v.name}
            </Link>
          ))}
        </nav>
        <nav aria-label="Layout" className="tabs push">
          {layouts
            .filter((l) => l.when)
            .map((l) => (
              <Link key={l.id} href={at(viewQuery({ ...config, layout: l.id }, viewId, asked))} aria-current={config.layout === l.id ? "page" : undefined}>
                {l.name}
              </Link>
            ))}
        </nav>
      </header>

      <Filters databaseId={id} fields={fields} config={config} viewId={viewId} at={asked} people={people} />
      <Sorts databaseId={id} fields={fields} config={config} viewId={viewId} at={asked} />
      {config.layout === "board" && groups.length > 1 && (
        <nav aria-label="Columns" className="tabs">
          {groups.map((g) => (
            <Link key={g.id} href={at(viewQuery({ ...config, groupBy: g.id }, viewId))} aria-current={g.id === by?.id ? "page" : undefined}>
              By {g.name.toLowerCase()}
            </Link>
          ))}
        </nav>
      )}
      {dated && (
        <div className="bar bar--dates">
          <h2>{config.layout === "calendar" ? say(month) : `${say(month, { month: "long", ...(month.slice(5) > "10" ? { year: "numeric" } : {}) })} to ${say(addMonths(month, 2))}`}</h2>
          <nav aria-label="Dates" className="tabs">
            <Link href={goTo(addMonths(month, -1))} scroll={false}>
              Previous month
            </Link>
            <Link href={goTo(today.slice(0, 7))} scroll={false} aria-current={month === today.slice(0, 7) ? "date" : undefined}>
              Today
            </Link>
            <Link href={goTo(addMonths(month, 1))} scroll={false}>
              Next month
            </Link>
          </nav>
          <Dates databaseId={id} fields={fields} config={config} viewId={viewId} at={month} />
        </div>
      )}
      {changed && (
        <div className="quick">
          {canEdit && view && <ActionButton action={saveView.bind(null, id, view.id, config, undefined)}>Save to “{view.name}”</ActionButton>}
          {canEdit && (
            <ActionForm action={saveView.bind(null, id, null, config)} className="quick">
              <input name="name" required maxLength={80} placeholder="Save as a new view" aria-label="Name of the new view" autoComplete="off" />
              <button>Save view</button>
            </ActionForm>
          )}
          <Link href={view ? at(`view=${view.id}`) : `/databases/${id}`}>Undo changes</Link>
        </div>
      )}

      {config.layout === "board" && by ? (
        <Board databaseId={id} fields={fields} by={by} rows={rows} refs={refs} people={people} canEdit={canEdit} />
      ) : config.layout === "calendar" ? (
        <MonthOf databaseId={id} rows={rows} dateBy={config.dateBy!} endBy={config.endBy} month={month} weeks={weeks} today={today} canEdit={canEdit} />
      ) : config.layout === "timeline" ? (
        <Timeline databaseId={id} rows={rows} dateBy={config.dateBy!} endBy={config.endBy} from={`${month}-01`} to={last} today={today} canEdit={canEdit} />
      ) : rows.length === 0 ? (
        <div className="empty">
          <p>{config.filters.length ? "No rows match these filters." : canEdit ? "No rows yet. Add one below, or import a CSV file." : "No rows yet."}</p>
        </div>
      ) : (
        <Table databaseId={id} name={database.name} fields={fields} rows={rows} refs={refs} people={people} config={config} viewId={viewId} canEdit={canEdit} />
      )}
      {canEdit && (
        <ActionForm action={addRow.bind(null, id)} reset className="quick under" aria-label="Add a row">
          <input name="name" required={!database.templates.length} maxLength={200} placeholder="Add a row…" aria-label="Name of the new row" autoComplete="off" />
          {database.templates.length > 0 && (
            <select name="template" aria-label="Start from a template" defaultValue="">
              <option value="">Empty</option>
              {database.templates.map((t) => (
                <option key={t.id} value={t.id}>
                  From “{t.name}”
                </option>
              ))}
            </select>
          )}
          <button>Add</button>
          {config.filters.length > 0 && <span className="note">A new row only shows here once it matches the filters.</span>}
        </ActionForm>
      )}
      <p className="under inline">
        <span>
          {total === 1 ? "1 row" : `${total.toLocaleString("en-GB")} rows`}
          {pages > 1 && `, page ${page} of ${pages}`}
        </span>
        {undated > 0 && <Link href={at(viewQuery(alsoWith({ ...config, layout: "table" }, [config.dateBy!, ...(config.endBy ? [config.endBy] : [])].map((f) => ({ field: f, op: "empty" as const }))), viewId, asked))}>{undated === 1 ? "1 has no date" : `${undated.toLocaleString("en-GB")} have no date`}</Link>}
        {page > 1 && <Link href={turn(page - 1)}>Previous</Link>}
        {page < pages && <Link href={turn(page + 1)}>Next</Link>}
        {total > 0 && (
          <a href={`/api/databases/${id}/export?${viewQuery(config)}`} download>
            Export {config.filters.length ? "these rows" : "all rows"} as CSV
          </a>
        )}
        {canEdit && <ImportCsv id={id} className="quiet" />}
      </p>

      <div className="record">
        <div className="record__main">
          {canEdit && (
            <section aria-labelledby="fields-h">
              <h2 id="fields-h">Fields</h2>
              {fields.map((f, i) => (
                <EditField key={f.id} databaseId={id} field={f} fields={fields} targets={targets} pairedWith={all.find((d) => d.id === f.relation?.database)?.name} filled={filled[f.id] ?? 0} first={i === 0} last={i === fields.length - 1} />
              ))}
              <details className="edit" open={fields.length === 0}>
                <summary>New field</summary>
                <NewField databaseId={id} databases={all} fields={fields} targets={targets} />
              </details>
            </section>
          )}
        </div>
        <aside className="record__side" aria-label="Details">
          <Favourite session={session} about={{ kind: "database", id }} />
          {view && (
            <section aria-labelledby="view-h">
              <h2 id="view-h">The view “{view.name}”</h2>
              <Favourite session={session} about={{ kind: "view", id: view.id }} />
              {canEdit && (
                <>
                  <p className="inline">
                    {views[0]?.id !== view.id && <ActionButton action={moveView.bind(null, id, view.id, -1)}>Move left</ActionButton>}
                    {views.at(-1)?.id !== view.id && <ActionButton action={moveView.bind(null, id, view.id, 1)}>Move right</ActionButton>}
                  </p>
                  <details className="edit">
                    <summary>Rename the view</summary>
                    <ActionForm action={renameView.bind(null, id, view.id)} className="fields" key={view.name}>
                      <label>
                        Name
                        <input name="name" required maxLength={80} defaultValue={view.name} autoComplete="off" />
                      </label>
                      <button>Rename</button>
                    </ActionForm>
                  </details>
                </>
              )}
            </section>
          )}
          {canEdit && database.templates.length > 0 && (
            <section aria-labelledby="templates-h">
              <h2 id="templates-h">Templates</h2>
              <ul className="rows">
                {database.templates.map((t) => (
                  <li key={t.id} className="row">
                    <span className="row__main">{t.name}</span>
                    <ActionButton action={deleteTemplate.bind(null, id, t.id)} className="quiet danger" aria-label={`Delete the template ${t.name}`} confirm={`Delete the template “${t.name}” for everyone? Rows made from it stay.`}>
                      Delete
                    </ActionButton>
                  </li>
                ))}
              </ul>
              <p className="note">To make one, or change one, open a row and use it as a template.</p>
            </section>
          )}
          <Linked items={linked} />
          {canEdit && (
            <details className="edit">
              <summary>Rename</summary>
              <ActionForm action={renameDatabase.bind(null, id)} className="fields" key={database.name}>
                <label>
                  Name
                  <input name="name" required maxLength={80} defaultValue={database.name} autoComplete="off" />
                </label>
                <button>Rename</button>
              </ActionForm>
            </details>
          )}
          <div className="stack">
            {canEdit && view && (
              <ActionButton action={deleteView.bind(null, id, view.id)} className="quiet danger" confirm={`Delete the view “${view.name}” for everyone? The rows stay.`}>
                Delete this view
              </ActionButton>
            )}
            {(role === "admin" || (canEdit && database.createdBy === session.user.id)) && (
              <ActionButton action={deleteDatabase.bind(null, id)} className="quiet danger" confirm={`Delete “${database.name}” with all its rows and their discussions? You can put it back from the trash for ${TRASH_DAYS} days.`}>
                Delete database
              </ActionButton>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

import { TRASH_DAYS } from "@platform/team/model";
import { alsoWith, canCover, canGroup, isDated, type Layout, type ViewConfig } from "@platform/team/table";
import type { Metadata } from "next";
import { Favourite } from "@/components/favourite";
import { ActionButton, ActionForm } from "@/components/forms";
import Link from "@/components/link";
import { Linked } from "@/components/record";
import { SeenByBadge, Sharing } from "@/components/seen-by";
import { addDays, addMonths, dayOf, monthWeeks } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { first, viewFrom, viewQuery, type Search } from "@/lib/view";
import { addRow, deleteDatabase, deleteTemplate, deleteView, moveView, renameDatabase, renameView, saveView, setPrivate } from "../actions";
import { Board } from "../board";
import { FilesGo } from "../cell";
import { Gallery } from "../gallery";
import { MonthOf } from "../month";
import { ImportCsv } from "../import";
import { Table } from "../table";
import { Timeline } from "../timeline";
import { Dates, EditField, Filters, Groups, NewField, Pictures, Shown, Sorts } from "../tools";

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
  const { database, canChange, views, view, config, rows, groups: parts, refs, total, undated, page, pages, linked } = await orNotFound(team().databases.open(session, id, { viewId: first(p.view), config: viewFrom(p), page: Number(first(p.page) ?? 1), span, today, tz }));
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const canEdit = role !== "viewer" && canChange;
  const seen = await orNotFound(team().shares.seenBy(session, { kind: "database", id }));
  const own = canEdit && database.createdBy === session.user.id;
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
  // A gallery starts with pictures if there are any to show.
  const pictures = (fields.find((f) => f.type === "files") ?? fields.find(canCover))?.id;
  const layouts: { id: Layout; name: string; when: boolean; with?: Partial<ViewConfig> }[] = [
    { id: "table", name: "Table", when: true },
    { id: "board", name: "Board", when: fields.some(canGroup) },
    { id: "gallery", name: "Gallery", when: true, with: { cover: config.cover ?? pictures } },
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
        </Link>{" "}
        <SeenByBadge seen={seen} />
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
              <Link key={l.id} href={at(viewQuery({ ...config, ...l.with, layout: l.id }, viewId, asked))} aria-current={config.layout === l.id ? "page" : undefined}>
                {l.name}
              </Link>
            ))}
        </nav>
      </header>

      <Filters databaseId={id} fields={fields} config={config} viewId={viewId} at={asked} people={people} />
      <div className="viewing">
        <Sorts databaseId={id} fields={fields} config={config} viewId={viewId} at={asked} />
        {config.layout === "table" && <Groups databaseId={id} fields={fields} config={config} viewId={viewId} />}
        {!dated && <Shown databaseId={id} fields={fields} config={config} viewId={viewId} page={page} />}
      </div>
      {config.layout === "gallery" && <Pictures databaseId={id} fields={fields} config={config} viewId={viewId} />}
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

      <FilesGo value={database.isPrivate ? "private" : "shared"}>
      {config.layout === "board" && by ? (
        <Board databaseId={id} fields={fields} config={config} by={by} rows={rows} refs={refs} people={people} canEdit={canEdit} />
      ) : config.layout === "calendar" ? (
        <MonthOf databaseId={id} rows={rows} dateBy={config.dateBy!} endBy={config.endBy} month={month} weeks={weeks} today={today} canEdit={canEdit} />
      ) : config.layout === "timeline" ? (
        <Timeline databaseId={id} rows={rows} dateBy={config.dateBy!} endBy={config.endBy} from={`${month}-01`} to={last} today={today} canEdit={canEdit} />
      ) : total === 0 ? (
        <div className="empty">
          <p>{config.filters.length ? "No rows match these filters." : canEdit ? "No rows yet. Add one below, or import a CSV file." : "No rows yet."}</p>
        </div>
      ) : config.layout === "gallery" ? (
        <Gallery databaseId={id} name={database.name} fields={fields} rows={rows} refs={refs} people={people} config={config} />
      ) : (
        <Table databaseId={id} name={database.name} fields={fields} rows={rows} groups={parts} page={page} refs={refs} people={people} config={config} viewId={viewId} canEdit={canEdit} />
      )}
      </FilesGo>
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
                <NewField databaseId={id} isPrivate={database.isPrivate} databases={all} fields={fields} targets={targets} />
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
          <Sharing session={session} about={{ kind: "database", id }} seen={seen} note="They can read every row and what’s written in it. Files added while it’s private, and rows of other private databases, stay private." />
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
            {own && (
              <ActionButton action={setPrivate.bind(null, id, !database.isPrivate)} confirm={database.isPrivate ? `Open “${database.name}” to everyone in the workspace? They can then see and change every row, with its discussion and what's written in it.` : `Make “${database.name}” private? Only you will see it, until you share it. Databases linked to it no longer show its rows to others. The names of their fields, and what their histories already say, stay.`}>
                {database.isPrivate ? "Open to the whole workspace" : "Make private"}
              </ActionButton>
            )}
            {canEdit && view && (
              <ActionButton action={deleteView.bind(null, id, view.id)} className="quiet danger" confirm={`Delete the view “${view.name}” for everyone? The rows stay.`}>
                Delete this view
              </ActionButton>
            )}
            {canEdit && (role === "admin" || own) && (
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

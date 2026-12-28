/** Demo data for the team apps, made through the same services people use. Safe to run again. */
import { createDevAuth, devMembers, type Session } from "@platform/auth";
import { createMemoryBilling } from "@platform/billing";
import type { DbHandle } from "@platform/db";
import { createLocalStorage } from "@platform/storage";
import { mentionToken } from "@platform/team/text";
import { createMailTransport, createSecretBox, createTeam } from "@platform/team/server";

export async function seedTeam(h: DbHandle, env: { SESSION_SECRET: string; STORAGE_SECRET: string; MAIL_SECRET: string; STORAGE_DIR?: string | undefined }): Promise<boolean> {
  const team = createTeam({
    db: h.db,
    auth: createDevAuth({ secret: env.SESSION_SECRET, members: devMembers }),
    billing: createMemoryBilling(),
    mail: { storage: createLocalStorage({ root: env.STORAGE_DIR ?? "./.data/files", secret: env.STORAGE_SECRET, urlBase: "/api/files" }), secrets: createSecretBox(env.MAIL_SECRET), transport: createMailTransport() },
  });
  const [maria, james] = devMembers.map((m): Session => ({ user: m.user, workspaceId: m.workspaceId })) as [Session, Session];
  if ((await team.chat.channels(maria)).length) return false;

  const at = (s: Session) => mentionToken({ label: s.user.name, kind: "user", id: s.user.id });
  const link = (kind: "task" | "note", x: { id: string; title: string }) => mentionToken({ label: x.title, kind, id: x.id });
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const time = (n: number, hhmm: string) => new Date(`${day(n)}T${hhmm}:00Z`);

  const intake = await team.tasks.createProject(maria, "Winter intake");
  const website = await team.tasks.createProject(maria, "Website");
  const letters = await team.tasks.create(maria, { title: "Rewrite the decision letters in plain English", body: "Two pages at most. Start with the decision, then what happens next.", projectId: intake.id, assigneeId: james.user.id, priority: 2, dueOn: day(3), status: "doing" });
  const phones = await team.tasks.create(james, { title: "Agree phone cover for the holidays", projectId: intake.id, assigneeId: maria.user.id, dueOn: day(-1), priority: 3, status: "todo" });
  await team.tasks.create(maria, { title: "Add opening hours to the contact page", projectId: website.id, assigneeId: james.user.id, status: "todo", dueOn: day(8) });
  await team.tasks.create(james, { title: "Check the form on an old phone", projectId: website.id, status: "backlog", priority: 1 });
  await team.tasks.create(james, { title: "Order more envelopes", assigneeId: james.user.id, status: "done" });
  await team.tasks.comment(james, letters.id, `${at(maria)} first draft is ready. Can you check the part about appeals?`);

  const note = await team.notes.create(maria, {
    title: "Weekly intake meeting",
    text: `## This week\n\n- Applications are up by a third\n- ${at(james)} is on the letters\n\n## To do\n\n- [ ] ${link("task", letters)}\n- [ ] ${link("task", phones)}\n- [x] Book the big room\n\n## Decisions\n\n> We answer every application within ten working days.\n`,
  });
  await team.notes.comment(james, note.id, "> We answer every application within ten working days.\n\nShould we say this on the website too?");
  await team.favourites.set(maria, { kind: "note", id: note.id }, true);
  const template = await team.notes.create(maria, { title: "Meeting notes", text: "## Who's here\n\n- \n\n## What we talked about\n\n- \n\n## To do\n\n- [ ] \n" });
  await team.notes.setTemplate(maria, template.id, true);
  const phone = await team.notes.create(james, { title: "How we answer the phone", text: "# How we answer the phone\n\n1. Say your name and the team\n2. Ask for the reference, like **DKT-0042**\n3. Never read personal details back\n" });

  await team.notes.create(james, { title: "When someone is upset", text: "Let them finish. Say what you'll do, and by when.\n", parentId: phone.id });

  const general = await team.chat.createChannel(maria, { name: "general", topic: "News for everyone", memberIds: devMembers.map((m) => m.user.id) });
  const desk = await team.chat.createChannel(james, { name: "front-desk", topic: "Who's in, and what's come up", memberIds: [maria.user.id] });
  await team.chat.post(maria, general.id, `Morning all. Agenda for today is in ${link("note", note)}.`);
  const question = await team.chat.post(james, general.id, "Is the new form live yet?");
  await team.chat.post(maria, general.id, "Yes, since this morning.", question.id);
  await team.chat.react(james, question.id, "👍");
  await team.chat.post(james, desk.id, `Someone called about their decision letter. I've put notes on ${link("task", letters)}.`);
  const dm = await team.chat.openDm(james, [maria.user.id]);
  await team.chat.post(james, dm.id, "Have you got ten minutes this afternoon?");

  const forms = await team.files.createFolder(maria, { name: "Printed forms" });
  await team.files.upload(maria, { name: "Phone script.txt", bytes: new TextEncoder().encode("Say your name and the team. Ask for the reference.\n"), folderId: forms.id });

  const kit = await team.databases.create(maria, "Equipment");
  const state = await team.databases.addField(maria, kit.id, { name: "State", type: "choice", options: ["Working", "Being repaired", "Lost"] });
  const holder = await team.databases.addField(maria, kit.id, { name: "Who has it", type: "person" });
  const cost = await team.databases.addField(maria, kit.id, { name: "Cost", type: "number" });
  const check = await team.databases.addField(maria, kit.id, { name: "Next check", type: "date" });
  const about = await team.databases.addField(maria, kit.id, { name: "About", type: "link" });
  const [working, repair] = state.options!;
  await team.databases.addRow(maria, kit.id, { name: "Front desk printer", data: { [state.id]: repair!.id, [cost.id]: 249.5, [check.id]: day(4), [about.id]: `task:${phones.id}` } });
  await team.databases.addRow(maria, kit.id, { name: "Laptop 7", data: { [state.id]: working!.id, [holder.id]: james.user.id, [cost.id]: 780, [check.id]: day(90) } });
  await team.databases.addRow(james, kit.id, { name: "Projector", data: { [state.id]: working!.id, [cost.id]: 420 } });
  const repairs = await team.databases.create(maria, "Repairs");
  await team.databases.addField(maria, repairs.id, { name: "Fixes", type: "rows", database: kit.id, pairName: "Repairs" });
  await team.databases.addField(maria, repairs.id, { name: "Invoices", type: "files" });
  const price = await team.databases.addField(maria, repairs.id, { name: "Price", type: "number" });
  const drum = await team.databases.addRow(maria, repairs.id, { name: "New printer drum", data: { [price.id]: 85 } });
  const [fixes] = (await team.databases.open(maria, repairs.id)).database.fields;
  const printer = (await team.databases.open(maria, kit.id)).rows.find((r) => r.name === "Front desk printer")!;
  await team.databases.point(maria, repairs.id, drum.id, fixes!.id, `row:${printer.id}`, true);
  await team.databases.addField(maria, kit.id, { name: "Spent on repairs", type: "total", total: { via: fixes!.relation!.field, of: price.id, how: "sum" } });
  await team.databases.addField(maria, kit.id, { name: "Worth repairing", type: "formula", formula: "[Spent on repairs] < [Cost] / 2" });
  await team.databases.saveView(maria, kit.id, { name: "Checks", config: { layout: "calendar", filters: [], dateBy: check.id } });
  await team.databases.saveView(maria, kit.id, { name: "By state", config: { layout: "board", filters: [], groupBy: state.id } });

  const box = await team.mail.addMailbox(maria, { name: "Benefits", address: "benefits@docket.internal", shared: true });
  await team.mail.addMailbox(maria, { name: "Maria", address: "maria@docket.internal", shared: false });
  const own = await team.mail.addMailbox(james, { name: "James", address: "james@docket.internal", shared: false });
  await team.mail.compose(james, { mailboxId: own, to: "benefits@docket.internal", subject: "Question about the household form", text: "Hello,\n\nA family asked whether they need to list a student who only lives with them in the holidays. What should we tell them?\n\nThanks,\nJames" });
  await team.mail.compose(james, { mailboxId: own, to: "maria@docket.internal", subject: "Holiday cover", text: "Hi Maria,\n\nI can cover the phones on the 27th and 28th if you take the 30th.\n\nJames" });
  await team.mail.compose(maria, { mailboxId: box, to: "james@docket.internal", subject: "New template for replies", text: "Please use the new wording from today. It's in the notes." });
  await team.mail.deliver();

  const priya = await team.contacts.create(maria, { name: "Priya Nair", company: "Northside Housing", role: "Caseworker", email: "priya@northside.example.test", stage: "active", ownerId: james.user.id, about: "Refers most of our housing cases. Prefers a call before noon." });
  await team.contacts.create(james, { name: "Tom Achebe", company: "City Print", role: "Accounts", email: "tom@cityprint.example.test", stage: "talking", ownerId: maria.user.id });
  const northside = await team.companies.create(maria, { name: "Northside Housing", domain: "northside.example.test", stage: "active", ownerId: james.user.id, about: "Housing association. We take their referrals." });
  const deals = await team.databases.createPipeline(maria);
  const field = (name: string) => deals.fields.find((f) => f.name === name)!;
  await team.databases.addRow(maria, deals.id, { name: "Referral agreement for next year", data: { [field("Stage").id]: field("Stage").options![1]!.id, [field("With").id]: `company:${northside.id}`, [field("Value").id]: 12000, [field("Expected by").id]: day(40), [field("Looked after by").id]: james.user.id } });
  await team.tasks.create(james, { title: "Send Northside the new referral form", body: `Ask ${mentionToken({ label: priya.name, kind: "contact", id: priya.id })} who else at ${mentionToken({ label: northside.name, kind: "company", id: northside.id })} needs it.`, assigneeId: james.user.id, dueOn: day(5), status: "todo" });

  await team.events.create(maria, { title: "Weekly intake meeting", location: "Big room", body: `Notes: ${link("note", note)}`, startsAt: time(1, "10:00"), endsAt: time(1, "10:45"), attendees: [maria.user.id, james.user.id], repeat: { freq: "weekly", every: 1, count: 12 } });
  await team.events.create(james, { title: "Form training", location: "Front desk", body: "", startsAt: time(5, "13:00"), endsAt: time(5, "14:30"), attendees: [james.user.id] });
  return true;
}

/** @platform/team/server: the services behind the team apps. Server-only. */
import type { Auth, Session } from "@platform/auth";
import type { Model, ModelConfig } from "@platform/llm/model";
import type { Billing } from "@platform/billing";
import type { Database } from "@platform/db";
import { createAssistant } from "./assistant/index";
import { createBookings } from "./bookings";
import { createCalendars } from "./calendars/index";
import { createCalls, type CallServer } from "./calls";
import { createChat } from "./chat";
import { createMessageTools } from "./message-tools";
import { createComments } from "./comments";
import { createCompanies } from "./companies";
import { createContacts } from "./contacts";
import { createPreviews, type PreviewDeps } from "./previews";
import { createPresence } from "./presence";
import { createCore, type EntityProvider } from "./core";
import { createCrm } from "./crm";
import { createDatabases } from "./databases";
import { createEvents } from "./events";
import { createTeamCalendars } from "./team-calendars";
import { createExport } from "./export";
import { createFavourites } from "./favourites";
import { createFiles } from "./files";
import { createGitHub } from "./github";
import { createGuests } from "./guests";
import { createDay } from "./day";
import { createInbox } from "./inbox";
import { createMail, type MailDeps, type OAuthOptions } from "./mail/index";
import { createCanvases, createNotes } from "./notes";
import { createNotices, type NoticeDeps } from "./notices";
import { createShares } from "./shares";
import { createTasks } from "./tasks";
import { createTrash } from "./trash";

export interface TeamDeps {
  db: Database;
  auth: Auth;
  mail: MailDeps;
  /** Providers whose calendars people can connect. None are offered without this. */
  calendars?: OAuthOptions | undefined;
  /** Carries calls. They aren't offered without it. */
  calls?: CallServer | undefined;
  /** Makes a connection to a language model. The assistant isn't offered without it. */
  model?: ((config: ModelConfig) => Model) | undefined;
  /** Asks GitHub about pull requests. The real one unless given. */
  fetch?: typeof fetch | undefined;
  /** Told how much the files take up. */
  billing: Billing;
  /** Shows what pages linked to in chat are. Not done without it. */
  previews?: PreviewDeps | undefined;
  /** Tells people about notifications outside the app. Nothing is offered without it. */
  notices?: NoticeDeps | undefined;
  /** Things from other modules that can be linked, mentioned and searched. */
  entities?: EntityProvider[];
}

export function createTeam({ db, auth, mail, calendars, calls: callServer, model, billing, fetch, notices, previews, entities = [] }: TeamDeps) {
  const core = createCore({ db, auth });
  const { service: discussions, ...comments } = createComments(core);
  const { service: mailService, invitations } = createMail(core, mail, comments);
  const chat = createChat(core);
  const calls = createCalls(core, chat, callServer);
  const { service: events, desk } = createEvents(core, invitations, notices?.baseUrl, callServer !== undefined);
  const databases = createDatabases(core, comments);
  const notes = createNotes(core, comments);
  const canvases = createCanvases(core, comments);
  const files = createFiles(core, { storage: mail.storage, billing, mail: mailService });
  const { service: crmService, ...crm } = createCrm(core);
  const tasks = createTasks(core, comments);
  const contacts = createContacts(core, comments, crm);
  const companies = createCompanies(core, comments, crm, { mail: mailService, databases });
  const team = {
    /** Changing, deleting and settling what people said, on anything. */
    comments: discussions,
    tasks,
    notes,
    canvases,
    trash: createTrash({ notes, canvases, databases, files }),
    favourites: createFavourites(core),
    presence: createPresence(core),
    previews: createPreviews(core, chat, previews),
    chat: {
      ...chat.service,
      ...createMessageTools(core, chat, files),
      async leave(session: Session | null, channelId: string): Promise<void> {
        await chat.service.leave(session, channelId);
        await calls.left(channelId);
      },
    },
    calls: calls.service,
    guests: createGuests(core, chat),
    github: createGitHub(core, { secrets: mail.secrets, fetch }),
    shares: createShares(core, chat),
    mail: mailService,
    files,
    contacts,
    /** What contacts and companies have alike: fields of the team's own, tags, views and follow-ups. */
    crm: crmService,
    companies,
    /** All someone can see, to take away. */
    exportAll: createExport({ tasks, notes, canvases, databases, files, contacts, companies, events, chat: chat.service }),
    databases,
    events,
    day: createDay(core, events),
    teamCalendars: createTeamCalendars(core),
    bookings: createBookings(core, desk),
    calendars: createCalendars(core, { secrets: mail.secrets, oauth: calendars }),
    inbox: createInbox(core),
    notices: createNotices(core, notices),
    search: core.search,
    linked: core.linked,
    resolve: core.resolve,
  };
  for (const e of entities) core.register(e);
  return { ...team, assistant: createAssistant(core, team, { model, secrets: mail.secrets, fetch }) };
}
export type Team = ReturnType<typeof createTeam>;

export * as tables from "./db/schema";
export type * from "./db/schema";
export { TeamError, type EntityProvider, type Pointer } from "./core";
export type { TeamCalendarInput, TeamCalendarView } from "./team-calendars";
export { callServerFromEnv, type CallJoin, type CallServer, type CallView } from "./calls";
export { createLiveBus, type LiveBus } from "./live";
export { answerTo, createMailTransport, createSecretBox, MailProblem, oauthFromEnv, SIGN_IN_MINUTES, type MailboxView, type OAuthOptions, type SignInInput, type AccountChange, type FolderCopy, type FolderNews, type FolderState, type FolderWatcher, type MailTransport, type MailRuleInput, type MailRuleView, type MailState, type MailView, type MailLabel, type MailSnippet, type ScheduledMail, type Filing, type Several, FILINGS, originalCsp, type DraftKey, type DraftListItem, type DraftView as MailDraftView, type ThreadListItem, type ThreadMessage } from "./mail/index";
export type { DatabaseItem, RowGroup, RowView } from "./databases";
export type { BookedView, BookingInput, BookingPageView, PublicBooking, PublicPage, TeamTimes } from "./bookings";
export type { CalendarView } from "./calendars/index";
export type { CalendarSettings, EventItem, EventScope, GuestView, PersonView } from "./events";
export type { OtherCalendar } from "./calendars/api";
export type { FileItem, FileQuery, FileShown, FileSpace, FileTarget, Several as SeveralFiles, Upload } from "./files";
export { zip, type ZipEntry } from "./zip";
export { NOTE_FIELD, type NoteLine } from "./notes";
export type { Trashed } from "./trash";
export { newPushKeys, pushFromEnv, type NoticeDeps, type NoticeSettings } from "./notices";
export type { Around } from "./companies";
export { emailsOf, phonesOf, type ImportChoices, type ImportMatch, type ImportReport } from "./contacts";
export type { CrmChange, CrmSeveral } from "./crm";
export type { ChannelView, MessageView } from "./chat";
export type { LinkPreview } from "./previews";
export type { FoundMessage, ScheduledView } from "./message-tools";
export type { GuestPage, GuestSaid, GuestView as ChannelGuest } from "./guests";
export type { GitHubSettings, TaskPull } from "./github";
export type { HistoryItem } from "./comments";
export type { DayView, PlanItem } from "./day";
export { INBOX_SHOW, type InboxItem, type InboxQuery, type InboxShow, type InboxState } from "./inbox";
export type { AskOptions, AssistantSettings, DraftField, DraftView, OwnSettings, PromptView, RunView } from "./assistant/index";
export { CHATGPT_MINUTES } from "./assistant/chatgpt";
export type { SeenBy } from "./shares";
export type { TaskListItem, TaskQuery } from "./tasks";

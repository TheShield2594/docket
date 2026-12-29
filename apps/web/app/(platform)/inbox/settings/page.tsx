import { ASKED_FOR, asTime, INBOX_SOURCE_LABEL, NOTICE_KIND_LABEL, NOTICE_TYPE_LABEL, NOTIFICATION_TYPES, type InboxSource, type NoticeKind } from "@platform/team/notices";
import { kindLabel } from "@platform/team/model";
import type { Metadata } from "next";
import { ActionButton, ActionForm } from "@/components/forms";
import Link from "@/components/link";
import { SettingsFrame } from "@/components/settings-frame";
import { brief, sayTime } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { team } from "@/lib/platform";
import { thisDevice } from "@/lib/push-device";
import { hourClock, timeZone } from "@/lib/time";
import { removeDevice, saveInboxRules, saveNotices, setMuted } from "../actions";
import { ThisBrowser } from "./this-browser";

export const metadata: Metadata = { title: "Notifications" };

export default async function NoticesPage() {
  const session = await requireSession();
  const [tz, here, rules] = await Promise.all([timeZone(), thisDevice(), orNotFound(team().inbox.rules(session))]);
  const clock = await hourClock();
  const { push, digest } = team().notices.offered;
  const { settings: v, devices, muted } = await orNotFound(team().notices.settings(session, tz));
  const others = devices.filter((d) => d.id !== here);
  return (
    <SettingsFrame current="/inbox/settings">
      <p className="crumb">
        <Link href="/inbox" data-hotkey="u">
          Inbox
        </Link>
      </p>
      <h1>Notifications</h1>
      <section className="block" aria-labelledby="rules-h">
        <h2 id="rules-h">What reaches your inbox</h2>
        <ActionForm action={saveInboxRules} className="fields" key={JSON.stringify(rules)}>
          <div className="rules">
            {NOTIFICATION_TYPES.map((t) => (
              <label key={t}>
                {NOTICE_TYPE_LABEL[t]}
                <select name={`type:${t}`} defaultValue={rules.offTypes.includes(t) ? "off" : rules.pinned.includes(t) ? "top" : "in"}>
                  <option value="top">At the top</option>
                  <option value="in">In the inbox</option>
                  {!ASKED_FOR.includes(t) && <option value="off">Keep out</option>}
                </select>
              </label>
            ))}
          </div>
          <fieldset>
            <legend>From</legend>
            {(Object.keys(INBOX_SOURCE_LABEL) as InboxSource[]).map((x) => (
              <label key={x} className="check">
                <input type="checkbox" name="source" value={x} defaultChecked={!rules.offSources.includes(x)} /> {INBOX_SOURCE_LABEL[x]}
              </label>
            ))}
          </fieldset>
          <p className="note">What you keep out doesn&apos;t arrive at all, so you won&apos;t hear about it outside the app either. The things themselves stay where they are.</p>
          <button className="button--primary">Save</button>
        </ActionForm>
      </section>
      <h2>While the app is closed</h2>
      <p>Hear about what&apos;s in your inbox from your browser or by email. Everything below is off until you turn it on, and only for you.</p>
      {!push && !digest && <p className="note">Neither is set up on this server. Whoever runs it can: see docs/notifications.md.</p>}
      {push && (
        <section className="block" aria-labelledby="push-h">
          <h2 id="push-h">In your browser</h2>
          <ThisBrowser publicKey={push} device={devices.find((d) => d.id === here)?.id ?? null} />
          <p className="note">They travel through servers of your browser&apos;s maker, encrypted. Signing out here turns them off.</p>
          {others.length > 0 && (
            <ul className="rows">
              {others.map((d) => (
                <li key={d.id} className="row">
                  <span className="row__main">{d.label}</span>
                  <span>since {brief(d.createdAt, tz, clock)}</span>
                  <ActionButton action={removeDevice.bind(null, d.id)} className="quiet" aria-label={`Turn off: ${d.label}`}>
                    Turn off
                  </ActionButton>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {(push || digest) && (
        <ActionForm action={saveNotices} className="fields block" key={JSON.stringify(v)}>
          {digest && (
            <fieldset>
              <legend>By email</legend>
              <label className="check">
                <input type="checkbox" name="digest" defaultChecked={v.digest} /> Once a day, if something new is still waiting
              </label>
              <label>
                Sent after
                <select name="hour" defaultValue={v.digestHour}>
                  {Array.from({ length: 24 }, (_, h) => (
                    <option key={h} value={h}>
                      {sayTime(asTime(h * 60), clock)}
                    </option>
                  ))}
                </select>
              </label>
              <p className="note">It goes to {session.user.email}. Each one has a link that turns it off.</p>
            </fieldset>
          )}
          {push ? (
            <fieldset>
              <legend>What&apos;s due today</legend>
              <label>
                Tell me in my browsers
                <select name="due" defaultValue={v.dueHour ?? ""}>
                  <option value="">Never</option>
                  {Array.from({ length: 24 }, (_, h) => (
                    <option key={h} value={h}>
                      At {sayTime(asTime(h * 60), clock)}
                    </option>
                  ))}
                </select>
              </label>
              <p className="note">One notification a day, and only when something is. Reminders you set on a task come as well, at their own time.</p>
            </fieldset>
          ) : (
            <input type="hidden" name="due" value={v.dueHour ?? ""} />
          )}
          {!digest && <input type="hidden" name="hour" value={v.digestHour} />}
          <fieldset>
            <legend>About</legend>
            {(Object.keys(NOTICE_KIND_LABEL) as NoticeKind[]).map((k) => (
              <label key={k} className="check">
                <input type="checkbox" name="kind" value={k} defaultChecked={v.kinds.includes(k)} /> {NOTICE_KIND_LABEL[k]}
              </label>
            ))}
          </fieldset>
          <fieldset>
            <legend>What they say</legend>
            <label className="check">
              <input type="checkbox" name="details" defaultChecked={v.details} /> Say who and what
            </label>
            <p className="note">Otherwise only the kind of thing, such as “Someone mentioned you”. Titles can show on a locked screen, and in your mail.</p>
          </fieldset>
          <fieldset>
            <legend>Quiet hours</legend>
            <label className="check">
              <input type="checkbox" name="quiet" defaultChecked={v.quietFrom !== null} /> Send nothing during these hours
            </label>
            <div className="fields__row">
              <label>
                From
                <input type="time" name="from" defaultValue={asTime(v.quietFrom ?? 19 * 60)} />
              </label>
              <label>
                Until
                <input type="time" name="to" defaultValue={asTime(v.quietTo ?? 8 * 60)} />
              </label>
            </div>
            <p className="note">Times are in {tz.replaceAll("_", " ")}. Whatever is still unread afterwards comes then, as one notification.</p>
          </fieldset>
          <button className="button--primary">Save</button>
        </ActionForm>
      )}
      {(push || digest) && (
        <section className="block" aria-labelledby="muted-h">
          <h2 id="muted-h">Muted</h2>
          {muted.length === 0 ? (
            <p className="note">Nothing. Once something above is on, channels, tasks, notes and so on have a Mute button. Muted things still show in your inbox.</p>
          ) : (
            <ul className="rows">
              {muted.map((m) => (
                <li key={`${m.kind}:${m.id}`} className="row">
                  <Link href={m.href} className="row__main">
                    {m.title}
                  </Link>
                  <span className="kind">{kindLabel(m.kind)}</span>
                  <ActionButton action={setMuted.bind(null, { kind: m.kind, id: m.id }, false)} className="quiet" aria-label={`Unmute: ${m.title}`}>
                    Unmute
                  </ActionButton>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </SettingsFrame>
  );
}

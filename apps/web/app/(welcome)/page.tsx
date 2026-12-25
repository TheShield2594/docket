import { redirect } from "next/navigation";
import { currentSession } from "@/lib/platform";
import { Apps } from "./apps";
import { Command } from "./command";
import { Opening } from "./opening";

export const dynamic = "force-dynamic";

const SOURCE = "https://github.com/TheShield2594/docket";

/** Everything that goes somewhere else, and when. Each is described in docs/. */
const LEAVES: [string, string][] = [
  ["Mail people send", "Goes out through their own mail account, as it would from any mail app. Receipts for forms go through a mail server you pick, if you want them."],
  ["Connected calendars", "Events are copied both ways with Google or Outlook, for the people who connect theirs."],
  ["Pull request checks", "Off until an admin turns them on. Then the server asks GitHub about the pull requests you’ve linked to."],
  ["Browser notifications", "Off until each person turns them on. They pass through the push service of whoever makes the browser."],
  ["Questions to the assistant", "Off until an admin picks a provider, which can be a model you run yourself. What it looks up for an answer is sent there. Mail, private things and form responses are held back unless an admin allows them."],
  ["Pictures in mail", "Fetched only when the person reading asks for them, so tracking pixels don’t load by themselves."],
];

const STEPS: [string, string][] = [
  ["Get the code", `git clone ${SOURCE} && cd docket`],
  ["Write the settings, with your own address", "docker/setup.sh docket.example.org"],
  ["Build it and start it", "docker compose up -d --build --wait"],
  ["Add yourself. It prints your password once", 'docker compose run --rm web people add "Ada Lovelace" ada@example.org admin'],
];

export default async function Welcome() {
  if (await currentSession()) redirect("/inbox");
  return (
    <>
      <main id="main" tabIndex={-1}>
        <Opening source={SOURCE} />

        <Apps />

        <section className="w-link" aria-labelledby="link-h">
          <figure>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/welcome/linked.webp" width={624} height={712} loading="lazy" alt="A panel headed Linked, listing two tasks, a chat message and a repeating event." />
            <figcaption>Beside the notes for a weekly meeting: everything that mentions them.</figcaption>
          </figure>
          <div>
            <h2 id="link-h">Type @ to point at anything</h2>
            <p className="w-large">Mention a task in a chat message and the task shows that message too. It works the same for people, notes, files, mail, events and form responses.</p>
            <p>Mentioning something never gives anyone access to it. If a colleague can’t open the thing you linked, their page leaves out its name as well.</p>
          </div>
        </section>

        <section className="w-list" aria-labelledby="list-h">
          <h2 id="list-h">Forms come back to one list</h2>
          <div className="w-list__words">
            <p>Build a form, send people the link, and what they fill in arrives here with a status, an owner and a history. It stays until somebody closes it. The amber dot goes once someone has started.</p>
            <p>
              Go down it with <kbd>j</kbd> and <kbd>k</kbd>, assign with <kbd>a</kbd>, close with <kbd>e</kbd>. When a decision needs a reason, it won’t save without one.
            </p>
          </div>
          <figure>
            <picture>
              <source media="(max-width: 900px)" srcSet="/welcome/docket-phone.webp" width={780} height={1132} />
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/welcome/docket.webp" width={2352} height={1478} loading="lazy" alt="The docket: benefit applications, each with where it stands, who sent it, its reference, who it’s assigned to and when it came in." />
            </picture>
            <figcaption>The docket on a test server. The applicants are made up.</figcaption>
          </figure>
        </section>

        <section className="w-leaves" aria-labelledby="leaves-h">
          <h2 id="leaves-h">What leaves your server</h2>
          <p className="w-large">The database and the files stay on it. Forms and booking pages load nothing from other sites, and neither does this page. These are the exceptions.</p>
          <dl>
            {LEAVES.map(([what, how]) => (
              <div key={what}>
                <dt>{what}</dt>
                <dd>{how}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="w-install" id="install" aria-labelledby="install-h">
          <div className="w-install__in">
            <div>
              <h2 id="install-h">Install it with Docker</h2>
              <p className="w-large">You need a server with Compose 2.24 or later, about 2 GB of memory, 5 GB of disk, and a name that points to it.</p>
              <ol className="w-steps">
                {STEPS.map(([what, line]) => (
                  <li key={what}>
                    <Command what={what} line={line} />
                  </li>
                ))}
              </ol>
              <p>
                Backups, updates and using your own proxy are in <a href={`${SOURCE}/blob/main/docs/docker.md`}>the Docker guide</a>.
              </p>
            </div>
            <div className="w-limits">
              <h3>Check these first</h3>
              <ul>
                <li>People sign in with an email address and a password. There’s no single sign-on and no second step, so a server that anyone can reach may want a VPN in front.</li>
                <li>One install is one workspace.</li>
                <li>Calls need a LiveKit server, which you run separately.</li>
                <li>If the connection drops you can carry on with the note you have open. Opening another one has to wait.</li>
              </ul>
            </div>
          </div>
        </section>
      </main>
      <footer className="w-foot">
        <span>Docket</span>
        <a href={SOURCE}>Source on GitHub</a>
        <a href="/sign-in">Sign in</a>
      </footer>
    </>
  );
}

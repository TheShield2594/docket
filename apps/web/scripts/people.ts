/**
 * Who can sign in, on a server of your own. Admins can do the same in the app, under
 * Settings, People; this is for adding the first one, and for when nobody can get in.
 * Changes the file in PLATFORM_PEOPLE_FILE:
 *
 *   people list
 *   people add "Ada Lovelace" ada@example.org admin    (or editor, or viewer)
 *   people role ada@example.org editor
 *   people password ada@example.org                    (makes a new one)
 *   people codes-off ada@example.org                   (turns off two-step sign-in)
 *   people codes-optional                              (stops requiring it of everyone)
 *   people remove ada@example.org
 *
 * Passwords are made here and shown once.
 */
import { AccountError, addPerson, hashPassword, newPassword, readPeople, updatePeople, updateWorkspace, readWorkspace, type Person, type Role } from "@platform/auth";
import { createLocalStorage } from "@platform/storage";
import { pictureKey } from "../lib/picture";

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};
const file = process.env.PLATFORM_PEOPLE_FILE ?? fail("PLATFORM_PEOPLE_FILE isn't set.");
const ROLES = ["admin", "editor", "viewer"];
const role = (r: string | undefined): Role => (ROLES.includes(r ?? "") ? (r as Role) : fail(`The role is ${ROLES.join(", ")}.`));

const [command, ...args] = process.argv.slice(2);
/** Changes the person with this address. */
const change = (email: string | undefined, how: (p: Person, people: Person[]) => string): Person =>
  updatePeople(file, (people, note) => {
    const p = people.find((x) => x.email.toLowerCase() === email?.toLowerCase());
    if (!p) throw new AccountError(`There's nobody with the address ${email ?? "(none given)"}.`);
    note("The server", how(p, people));
    return p;
  }).result;

try {
  switch (command) {
    case "list": {
      const people = readPeople(file);
      for (const p of people) console.log(`${p.role.padEnd(7)} ${p.name} <${p.email}>${p.codes ? "  two-step sign-in" : ""}${p.invited ? "  invited" : ""}`);
      if (!people.length) console.log("Nobody yet.");
      break;
    }
    case "add": {
      const [name, email, as] = args;
      if (!name?.trim() || !email) fail('Like this: people add "Ada Lovelace" ada@example.org admin');
      const { person, password } = await addPerson(file, { name: name!, email: email!, role: role(as) }, "The server");
      console.log(`Added ${person.name}. Their password is:\n\n  ${password}\n\nIt isn't shown again.`);
      break;
    }
    case "role": {
      const to = role(args[1]);
      const p = change(args[0], (x) => {
        x.role = to;
        return `made ${x.name} ${to === "viewer" ? "a" : "an"} ${to}`;
      });
      console.log(`${p.name} is now ${p.role === "viewer" ? "a" : "an"} ${p.role}.`);
      break;
    }
    case "password": {
      const password = newPassword();
      const hash = await hashPassword(password);
      const p = change(args[0], (x) => {
        x.password = hash;
        x.invited = undefined;
        return `made a new password for ${x.name}`;
      });
      console.log(`${p.name} is signed out everywhere. Their new password is:\n\n  ${password}\n\nIt isn't shown again.`);
      break;
    }
    case "codes-off": {
      const p = change(args[0], (x) => {
        x.codes = undefined;
        return `turned off two-step sign-in for ${x.name}`;
      });
      console.log(readWorkspace(file).requireCodes ? `${p.name} has to set two-step sign-in up again when they next sign in.` : `${p.name} can sign in with just a password.`);
      break;
    }
    case "codes-optional": {
      updateWorkspace(file, (w, note) => {
        w.requireCodes = undefined;
        note("The server", "stopped requiring two-step sign-in");
      });
      console.log("Nobody has to use two-step sign-in now.");
      break;
    }
    case "remove": {
      const p = change(args[0], (x, people) => {
        people.splice(people.indexOf(x), 1);
        return `removed ${x.name} <${x.email}>`;
      });
      const { STORAGE_DIR: root, STORAGE_SECRET: secret } = process.env;
      if (p.picture && root && secret) await createLocalStorage({ root, secret, urlBase: "/api/files" }).deleteObject(pictureKey(p.picture));
      console.log(`Removed ${p.name}. What they made stays.`);
      break;
    }
    default:
      fail('Use one of: list, add "Name" email role, role email role, password email, codes-off email, codes-optional, remove email.');
  }
} catch (e) {
  if (e instanceof AccountError) fail(e.message);
  throw e;
}

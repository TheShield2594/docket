/**
 * Who can sign in, on a server of your own. Changes the file in PLATFORM_PEOPLE_FILE:
 *
 *   people list
 *   people add "Ada Lovelace" ada@example.org admin    (or editor, or viewer)
 *   people role ada@example.org editor
 *   people password ada@example.org                    (makes a new one)
 *   people remove ada@example.org
 *
 * Passwords are made here and shown once.
 */
import { randomBytes, randomInt } from "node:crypto";
import { hashPassword, readPeople, writePeople, type Role } from "@platform/auth";

const file = process.env.PLATFORM_PEOPLE_FILE;
const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};
if (!file) fail("PLATFORM_PEOPLE_FILE isn't set.");
const ROLES = ["admin", "editor", "viewer"];
/** Without letters and digits that look alike. 20 of these is about 100 bits. */
const LETTERS = "abcdefghjkmnpqrstuvwxyz23456789";
const newPassword = () => Array.from({ length: 4 }, () => Array.from({ length: 5 }, () => LETTERS[randomInt(LETTERS.length)]).join("")).join("-");
const role = (r: string | undefined): Role => (ROLES.includes(r ?? "") ? (r as Role) : fail(`The role is ${ROLES.join(", ")}.`));

const people = readPeople(file!);
const [command, ...args] = process.argv.slice(2);
const find = (email: string | undefined) => people.find((p) => p.email.toLowerCase() === email?.toLowerCase()) ?? fail(`There's nobody with the address ${email ?? "(none given)"}.`);
/** Someone has to be able to change the settings only admins can. */
const keepAnAdmin = (left: { role: Role }[]) => void (left.some((p) => p.role === "admin") || fail("That's the only admin. Make someone else one first."));

switch (command) {
  case "list":
    for (const p of people) console.log(`${p.role.padEnd(7)} ${p.name} <${p.email}>`);
    if (!people.length) console.log("Nobody yet.");
    break;
  case "add": {
    const [name, email, as] = args;
    if (!name?.trim() || !/^[^\s@<>]+@[^\s@<>]+$/.test(email ?? "")) fail('Like this: people add "Ada Lovelace" ada@example.org admin');
    if (people.some((p) => p.email.toLowerCase() === email!.toLowerCase())) fail(`${email} is here already.`);
    const password = newPassword();
    // Never used again, even after they're removed: what they made still has it.
    writePeople(file!, [...people, { id: `usr_${randomBytes(10).toString("hex")}`, name: name!.trim(), email: email!, role: role(as), password: await hashPassword(password) }]);
    console.log(`Added ${name!.trim()}. Their password is:\n\n  ${password}\n\nIt isn't shown again.`);
    break;
  }
  case "role": {
    const p = find(args[0]);
    p.role = role(args[1]);
    keepAnAdmin(people);
    writePeople(file!, people);
    console.log(`${p.name} is now ${p.role === "viewer" ? "a" : "an"} ${p.role}.`);
    break;
  }
  case "password": {
    const p = find(args[0]);
    const password = newPassword();
    p.password = await hashPassword(password);
    writePeople(file!, people);
    console.log(`${p.name} is signed out everywhere. Their new password is:\n\n  ${password}\n\nIt isn't shown again.`);
    break;
  }
  case "remove": {
    const p = find(args[0]);
    const left = people.filter((x) => x !== p);
    keepAnAdmin(left);
    writePeople(file!, left);
    console.log(`Removed ${p.name}. What they made stays.`);
    break;
  }
  default:
    fail('Use one of: list, add "Name" email role, role email role, password email, remove email.');
}

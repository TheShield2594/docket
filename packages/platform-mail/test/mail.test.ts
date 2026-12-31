import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SMTPServer } from "smtp-server";
import { afterEach, describe, expect, it } from "vitest";
import { checkMessage, createConsoleMail, createFolderMail, createSmtpMail, mailFromEnv, MailError, writeNotice } from "../src";

const hello = { to: "ada@example.org", subject: "Hello", text: "Hi Ada" };

describe("checking a message", () => {
  it("refuses bad addresses and header tricks", () => {
    for (const to of ["", "ada", "a@b", "ada@example.org, bob@example.org", "ada@example.org\r\nBcc: x@y.org", "Ada <ada@example.org>"]) expect(() => checkMessage({ ...hello, to })).toThrow(MailError);
    expect(() => checkMessage({ ...hello, subject: "Hi\r\nBcc: x@y.org" })).toThrow(MailError);
  });

  it("refuses HTML that loads anything, and allows links and words about it", () => {
    for (const html of ['<img src="https://t.example/p.gif">', "<p><img\nsrc=x></p>", '<div style="background:url(https://x)">', '<table background="https://x">', '<link rel="stylesheet" href="https://x">', "<style>@import 'x'</style>"]) expect(() => checkMessage({ ...hello, html }), html).toThrow(/load anything/);
    expect(() => checkMessage({ ...hello, html: '<p>My url(x) src=1 is <a href="https://example.org/x">here</a></p>' })).not.toThrow();
    // Only pictures that come with it.
    const pictures = [{ cid: "logo", mimeType: "image/png", bytes: new Uint8Array([1]) }];
    expect(() => checkMessage({ ...hello, html: '<img src="cid:logo" alt="Us">' })).toThrow(MailError);
    expect(() => checkMessage({ ...hello, pictures, html: '<img src="cid:logo" alt="Us">' })).not.toThrow();
    for (const html of ['<img src="cid:logo"><img src="https://t.example/p.gif">', '<img src="cid:logo" srcset="https://t.example/p.gif">']) expect(() => checkMessage({ ...hello, pictures, html })).toThrow(MailError);
  });
});

it("writes a notice as text and as HTML that loads nothing, with a way to turn it off", () => {
  const n = writeNotice({ to: "ada@example.org", subject: "2 things", lines: ["Two <things>."], items: [{ words: '<img src="https://t.example/p.gif">', url: "https://us.test/a?b=1&c=2" }], open: { url: "https://us.test/inbox", words: "Open" }, off: { url: "https://us.test/off", words: "Stop" } });
  expect(() => checkMessage(n)).not.toThrow();
  expect(n.html).not.toContain("<img");
  expect(n.text).toContain("Stop: https://us.test/off");
  expect(n.unsubscribeUrl).toBe("https://us.test/off");
});

describe("development mail", () => {
  it("prints, or writes to a folder", async () => {
    const said: string[] = [];
    await createConsoleMail({ from: "d@example.org", print: (t) => said.push(t) }).send(hello);
    expect(said[0]).toContain("To: ada@example.org");

    const dir = await mkdtemp(join(tmpdir(), "mail-"));
    try {
      const { id } = await createFolderMail({ from: "d@example.org", dir }).send({ ...hello, html: '<p>Hi</p><img src="cid:logo">', pictures: [{ cid: "logo", mimeType: "image/png", bytes: new Uint8Array([1]) }] });
      expect(await readFile(join(dir, (await readdir(dir)).find((f) => f.endsWith(".html"))!), "utf8")).toContain('src="data:image/png;base64,AQ=="');
      const files = (await readdir(dir)).sort();
      expect(files.map((f) => f.split(".").pop())).toEqual(["html", "txt"]);
      expect(await readFile(join(dir, files[1]!), "utf8")).toContain(`Message-ID: <${id}>`);
    } finally {
      await rm(dir, { recursive: true });
    }
  });
});

describe("SMTP", () => {
  let server: SMTPServer | undefined;
  afterEach(() => new Promise<void>((done) => (server ? server.close(() => done()) : done())));
  async function listen(o: ConstructorParameters<typeof SMTPServer>[0]) {
    server = new SMTPServer({ authOptional: true, ...o });
    server.on("error", () => {});
    await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
    return (server.server.address() as AddressInfo).port;
  }

  it("sends both parts, with a way to turn it off", async () => {
    let raw = "";
    const port = await listen({
      onData(stream, _s, done) {
        stream.on("data", (d: Buffer) => (raw += d.toString()));
        stream.on("end", () => done());
      },
    });
    const mail = createSmtpMail({ from: "Docket <docket@example.org>", host: "127.0.0.1", port, secure: false, insecure: true });
    expect(await mail.send({ ...hello, html: '<p>Hi Ada</p><img src="cid:logo">', pictures: [{ cid: "logo", mimeType: "image/png", bytes: new Uint8Array([1]) }], id: "x1@docket", unsubscribeUrl: "https://example.org/off" })).toEqual({ id: "x1@docket" });
    expect(raw).toContain("Message-ID: <x1@docket>");
    expect(raw).toContain("From: Docket <docket@example.org>");
    expect(raw).toContain("text/plain");
    expect(raw).toContain("text/html");
    expect(raw).toMatch(/Content-Id: <logo>/i);
    expect(raw).toContain("Content-Disposition: inline");
    expect(raw).toContain("List-Unsubscribe-Post: List-Unsubscribe=One-Click");
  });

  it("says whether trying again could help, without repeating the address", async () => {
    const say = (responseCode: number) => ({ onRcptTo: (_a: unknown, _s: unknown, done: (e?: Error) => void) => done(Object.assign(new Error("<ada@example.org> no"), { responseCode })) });
    let port = await listen(say(550));
    const send = (secureOnly = false) => createSmtpMail({ from: "d@example.org", host: "127.0.0.1", port, secure: false, insecure: !secureOnly }).send(hello).catch((e: unknown) => e as MailError);
    const refused = (await send()) as MailError;
    expect([refused.code, refused.permanent]).toEqual(["refused", true]);
    expect(refused.message).not.toContain("ada@");
    await new Promise<void>((done) => server!.close(() => done()));
    port = await listen(say(451));
    expect(await send()).toMatchObject({ code: "unavailable" });
    await new Promise<void>((done) => server!.close(() => done()));
    server = undefined;
    expect(await send()).toMatchObject({ code: "unavailable" });
  });

  it("doesn't send in the clear", async () => {
    const port = await listen({ hideSTARTTLS: true });
    await expect(createSmtpMail({ from: "d@example.org", host: "127.0.0.1", port, secure: false }).send(hello)).rejects.toBeInstanceOf(MailError);
  });
});

describe("settings", () => {
  it("is off unless asked for, and says what's missing", () => {
    expect(mailFromEnv({})).toBe(null);
    expect(mailFromEnv({ PLATFORM_MAIL: "off" })).toBe(null);
    const base = { APP_URL: "https://example.org", PLATFORM_MAIL_FROM: "d@example.org" };
    expect(() => mailFromEnv({ PLATFORM_MAIL: "smtp", ...base })).toThrow("PLATFORM_MAIL_HOST");
    expect(() => mailFromEnv({ PLATFORM_MAIL: "console", PLATFORM_MAIL_FROM: "d@example.org" })).toThrow("APP_URL");
    expect(() => mailFromEnv({ PLATFORM_MAIL: "console", ...base, PLATFORM_MAIL_FROM: "nope" })).toThrow("PLATFORM_MAIL_FROM");
    expect(() => mailFromEnv({ PLATFORM_MAIL: "pigeon", ...base })).toThrow("pigeon");
    expect(mailFromEnv({ PLATFORM_MAIL: "smtp", PLATFORM_MAIL_HOST: "localhost", ...base })).toBeTruthy();
  });
});

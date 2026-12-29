"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type ReactNode } from "react";
import { ActionButton, ActionForm } from "@/components/forms";
import { PICTURE_SIDE } from "@/lib/picture";
import { sendFile } from "@/lib/send-file";
import { changePassword, newRecoveryCodes, offerCodes, removePicture, turnOffCodes, turnOnCodes } from "./actions";

/** The middle of a picture, small and square. Drawing it again leaves out everything else in the file. */
async function cropped(file: File): Promise<File> {
  const image = await createImageBitmap(file).catch(() => {
    throw new Error("This browser can't open that picture. Try a JPEG or PNG.");
  });
  const side = Math.min(image.width, image.height);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = PICTURE_SIDE;
  const c = canvas.getContext("2d")!;
  // JPEG has no see-through.
  c.fillStyle = "#1a1b1b";
  c.fillRect(0, 0, PICTURE_SIDE, PICTURE_SIDE);
  c.imageSmoothingQuality = "high";
  c.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, PICTURE_SIDE, PICTURE_SIDE);
  image.close();
  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/jpeg", 0.9));
  if (!blob) throw new Error("This browser couldn't make the picture smaller.");
  return new File([blob], file.name);
}

export function Picture({ has, children }: { has: boolean; /** The picture as it is. */ children: ReactNode }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function choose(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError(undefined);
    try {
      await sendFile("/api/people/picture", await cropped(file));
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  }
  return (
    <div className="picture">
      {children}
      <input
        ref={input}
        type="file"
        accept="image/*"
        hidden
        aria-label="Picture"
        onChange={(e) => {
          void choose(e.target.files?.[0]);
          // So the same one can be chosen again.
          e.target.value = "";
        }}
      />
      <button type="button" disabled={busy} onClick={() => input.current?.click()}>
        {busy ? "Adding…" : has ? "Change picture" : "Add a picture"}
      </button>
      {has && (
        <ActionButton action={removePicture} className="quiet">
          Remove
        </ActionButton>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function Copy({ text, children }: { text: string; children: ReactNode }) {
  const [said, setSaid] = useState("");
  return (
    <>
      <button
        type="button"
        onClick={() =>
          // Browsers only allow it over HTTPS, or on localhost.
          void Promise.resolve()
            .then(() => navigator.clipboard.writeText(text))
            .then(
              () => setSaid("Copied."),
              () => setSaid("This browser wouldn't copy it. Select it instead."),
            )
        }
      >
        {children}
      </button>
      <span className="note" role="status">
        {said}
      </span>
    </>
  );
}

function Recovery({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  return (
    <div className="once" role="status">
      <p>
        <strong>Keep these recovery codes somewhere safe.</strong> If you lose your phone, each of them signs you in once. They aren&apos;t shown again.
      </p>
      <ul className="recovery">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <p className="inline">
        <Copy text={codes.join("\n")}>Copy codes</Copy>
        <button type="button" className="button--primary" onClick={onDone}>
          I&apos;ve kept them
        </button>
      </p>
    </div>
  );
}

const PasswordField = () => (
  <label>
    Your password
    <input name="password" type="password" required autoComplete="current-password" />
  </label>
);

export function PasswordForm({ email, min }: { email: string; min: number }) {
  const [done, setDone] = useState(false);
  return (
    <ActionForm action={changePassword} reset className="fields" onDone={() => setDone(true)} onInput={() => setDone(false)}>
      {/* So password managers know whose it is. */}
      <input type="email" name="email" defaultValue={email} autoComplete="username" hidden readOnly />
      <label>
        Current password
        <input name="current" type="password" required autoComplete="current-password" />
      </label>
      <label>
        New password, at least {min} characters
        <input name="next" type="password" required minLength={min} autoComplete="new-password" />
      </label>
      <label>
        New password again
        <input name="again" type="password" required minLength={min} autoComplete="new-password" />
      </label>
      <p className="note">Your other browsers and devices will be signed out.</p>
      <p className="inline">
        <button>Change password</button>
        <span className="note" role="status">
          {done && "Password changed."}
        </span>
      </p>
    </ActionForm>
  );
}

type Offer = { setup: string; secret: string; qr: { side: number; path: string } };

export function Codes({ on, left }: { on: boolean; /** Unused recovery codes. */ left: number }) {
  const [offer, setOffer] = useState<Offer>();
  const [recovery, setRecovery] = useState<string[]>();

  if (recovery) return <Recovery codes={recovery} onDone={() => setRecovery(undefined)} />;
  if (on)
    return (
      <>
        <p>
          On. Signing in takes a code from your authenticator app. You have {left} recovery {left === 1 ? "code" : "codes"} left.
        </p>
        <details className="edit">
          <summary>Make new recovery codes</summary>
          <ActionForm
            className="fields"
            action={async (data) => {
              const done = await newRecoveryCodes(data);
              if (done.error !== undefined) return { error: done.error };
              setRecovery(done.recovery);
            }}
          >
            <p className="note">The ones you have now stop working.</p>
            <PasswordField />
            <button>Make new codes</button>
          </ActionForm>
        </details>
        <details className="edit">
          <summary>Turn off</summary>
          <ActionForm className="fields" action={turnOffCodes}>
            <PasswordField />
            <button className="danger">Turn off two-step sign-in</button>
          </ActionForm>
        </details>
      </>
    );
  if (!offer)
    return (
      <>
        <p>Off. Turn it on and signing in also takes a code from an app on your phone, so a stolen password isn&apos;t enough.</p>
        <ActionButton
          action={async () => {
            const o = await offerCodes();
            if (o.error !== undefined) return { error: o.error };
            setOffer(o);
          }}
        >
          Set up
        </ActionButton>
      </>
    );
  return (
    <>
      <div className="scan">
        <svg viewBox={`0 0 ${offer.qr.side} ${offer.qr.side}`} shapeRendering="crispEdges" role="img" aria-label="QR code for your authenticator app. The key beside it does the same.">
          <path d={offer.qr.path} fill="#000" />
        </svg>
        <div>
          <p>Scan this with an authenticator app, such as Google Authenticator, 1Password or Aegis.</p>
          <p className="note">Can&apos;t scan it? Enter this key in the app:</p>
          <p className="secret">{offer.secret.match(/.{1,4}/g)!.join(" ")}</p>
        </div>
      </div>
      <ActionForm
        className="fields"
        action={async (data) => {
          const done = await turnOnCodes(offer.setup, data);
          if (done.error !== undefined) return { error: done.error };
          setOffer(undefined);
          setRecovery(done.recovery);
        }}
      >
        <label>
          The six digits the app shows
          <input name="code" required inputMode="numeric" autoComplete="one-time-code" maxLength={10} autoFocus />
        </label>
        <PasswordField />
        <p className="note">Your other browsers and devices will be signed out.</p>
        <p className="inline">
          <button className="button--primary">Turn on</button>
          <button type="button" className="quiet" onClick={() => setOffer(undefined)}>
            Cancel
          </button>
        </p>
      </ActionForm>
    </>
  );
}

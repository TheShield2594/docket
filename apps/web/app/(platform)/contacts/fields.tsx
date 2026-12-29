import type { CrmData, CrmField } from "@platform/team/crm";
import { MentionInput } from "@/components/mention-input";
import { Several } from "./several-values";

type Values = { name: string; emails: string[]; phones: string[]; website: string; social: string[]; company: string; role: string; about: string; tags: string[]; custom: CrmData };

/** One input for each of the team's own fields. A form with `own` in it says what they all are now. */
export function OwnFields({ fields, value }: { fields: CrmField[]; value?: CrmData | undefined }) {
  if (!fields.length) return null;
  return (
    <div className="fields__row">
      {fields.map((f) => {
        const v = value?.[f.id];
        const name = `own.${f.id}`;
        if (f.type === "check")
          return (
            <label key={f.id} className="check">
              {/* Sent even when it isn't ticked, so that it can be unticked. */}
              <input type="hidden" name={name} value="" />
              <input type="checkbox" name={name} value="yes" defaultChecked={v === true} /> {f.name}
            </label>
          );
        return (
          <label key={f.id}>
            {f.name}
            {f.type === "choice" ? (
              <select name={name} defaultValue={v === undefined ? "" : String(v)}>
                <option value="">Not set</option>
                {f.options.map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </select>
            ) : (
              <input name={name} type={f.type === "date" ? "date" : "text"} inputMode={f.type === "number" ? "decimal" : f.type === "url" ? "url" : undefined} maxLength={2000} defaultValue={v === undefined ? "" : String(v)} autoComplete="off" />
            )}
          </label>
        );
      })}
    </div>
  );
}

export function TagsInput({ value, tags }: { value?: string[] | undefined; tags: string[] }) {
  return (
    <label>
      Tags
      <input name="tags" defaultValue={value?.join(", ")} placeholder="Separate several with commas" list="crm-tags" autoComplete="off" />
      <datalist id="crm-tags">
        {tags.map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
    </label>
  );
}

export function ContactFields({ value, fields, tags }: { value?: Values; fields: CrmField[]; tags: string[] }) {
  return (
    <>
      <label>
        Name
        <input name="name" required maxLength={200} defaultValue={value?.name} autoComplete="off" />
      </label>
      <div className="fields__row">
        <Several name="email" type="email" label="Email" more="Add an address" values={value?.emails ?? []} maxLength={254} />
        <Several name="phone" type="tel" label="Phone" more="Add a number" values={value?.phones ?? []} maxLength={40} />
      </div>
      <div className="fields__row">
        <label>
          Company
          <input name="company" maxLength={200} defaultValue={value?.company} autoComplete="off" />
        </label>
        <label>
          Role
          <input name="role" maxLength={200} defaultValue={value?.role} autoComplete="off" />
        </label>
      </div>
      <div className="fields__row">
        <label>
          Website
          <input name="website" inputMode="url" maxLength={500} defaultValue={value?.website} autoComplete="off" />
        </label>
        <Several name="social" type="text" label="Profile links" more="Add a link" values={value?.social ?? []} maxLength={500} />
      </div>
      <TagsInput value={value?.tags} tags={tags} />
      <OwnFields fields={fields} value={value?.custom} />
      <MentionInput name="about" label="About" showLabel defaultValue={value?.about ?? ""} rows={3} />
    </>
  );
}

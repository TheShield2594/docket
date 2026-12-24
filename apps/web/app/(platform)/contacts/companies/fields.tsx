import { MentionInput } from "@/components/mention-input";

export function CompanyFields({ value }: { value?: { name: string; domain: string | null; about: string } }) {
  return (
    <>
      <div className="fields__row">
        <label>
          Name
          <input name="name" required maxLength={200} defaultValue={value?.name} autoComplete="off" />
        </label>
        <label>
          Domain of their email addresses
          <input name="domain" maxLength={300} defaultValue={value?.domain ?? ""} placeholder="acme.org" autoComplete="off" autoCapitalize="none" spellCheck={false} />
        </label>
      </div>
      <MentionInput name="about" label="About" showLabel defaultValue={value?.about ?? ""} rows={3} />
    </>
  );
}

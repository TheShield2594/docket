import type { CrmData, CrmField } from "@platform/team/crm";
import { MentionInput } from "@/components/mention-input";
import { OwnFields, TagsInput } from "../fields";

type Values = { name: string; domain: string | null; about: string; tags: string[]; custom: CrmData };

export function CompanyFields({ value, fields, tags }: { value?: Values; fields: CrmField[]; tags: string[] }) {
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
      <TagsInput value={value?.tags} tags={tags} />
      <OwnFields fields={fields} value={value?.custom} />
      <MentionInput name="about" label="About" showLabel defaultValue={value?.about ?? ""} rows={3} />
    </>
  );
}

import { MentionInput } from "@/components/mention-input";

type Values = { name: string; email: string | null; phone: string; company: string; role: string; about: string };

export function ContactFields({ value }: { value?: Values }) {
  return (
    <>
      <label>
        Name
        <input name="name" required maxLength={200} defaultValue={value?.name} autoComplete="off" />
      </label>
      <div className="fields__row">
        <label>
          Email
          <input name="email" type="email" maxLength={254} defaultValue={value?.email ?? ""} autoComplete="off" />
        </label>
        <label>
          Phone
          <input name="phone" type="tel" maxLength={40} defaultValue={value?.phone} autoComplete="off" />
        </label>
        <label>
          Company
          <input name="company" maxLength={200} defaultValue={value?.company} autoComplete="off" />
        </label>
        <label>
          Role
          <input name="role" maxLength={200} defaultValue={value?.role} autoComplete="off" />
        </label>
      </div>
      <MentionInput name="about" label="About" showLabel defaultValue={value?.about ?? ""} rows={3} />
    </>
  );
}

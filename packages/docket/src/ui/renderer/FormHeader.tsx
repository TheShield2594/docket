import type { FormDefinition } from "../../schema/form";

/** The band above a form: its logo, if it has one, and its title. */
export function FormHeader({ definition, logoUrl }: { definition: FormDefinition; logoUrl: (fileId: string) => string }) {
  const { logo } = definition.theme;
  return (
    <header className="dk-header">
      {logo && <img src={logoUrl(logo.fileId)} alt={logo.decorative ? "" : logo.alt} width={logo.width} height={logo.height} />}
      <span className="dk-header__title">{definition.title}</span>
    </header>
  );
}

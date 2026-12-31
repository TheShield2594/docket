import { z } from "zod";
import { ID_PATTERN, OPTION_VALUE_PATTERN, RESERVED_IDS, TIME_PATTERN } from "./ids";

/** A logic expression, e.g. `age >= 65 and state == "IN"`. Parsed and checked by the logic module. */
export const expressionSchema = z.string().min(1, "Expression can't be empty.").max(1000, "Expression is longer than 1,000 characters.");

export const idSchema = z
  .string()
  .regex(ID_PATTERN, "Use lowercase letters, digits and underscores, starting with a letter (max 64 characters).")
  .refine((id) => !RESERVED_IDS.has(id), { message: "This word is reserved by the logic language." });

export const optionSchema = z.strictObject({
  value: z.string().regex(OPTION_VALUE_PATTERN, "Option values use letters, digits, '_', '.' or '-', starting with a letter or digit (max 64 characters)."),
  label: z.string().min(1).max(500),
});

export const validationRuleSchema = z.strictObject({
  /** Must be true for the answer to be valid. */
  expr: expressionSchema,
  message: z.string().min(1).max(500),
});

export const prefillSchema = z.strictObject({
  /** URL query parameter to read, e.g. `?email=…`. */
  param: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/).optional(),
  /** Signed-in user attribute. */
  user: z.enum(["email", "name"]).optional(),
  /** Only a signed link fills it in, and the respondent can't change it. The other two are then ignored. */
  locked: z.boolean().optional(),
});

export type Prefill = z.infer<typeof prefillSchema>;

/**
 * What the answer is, for browsers and assistive tech (HTML `autocomplete`, WCAG 1.3.5).
 * Lets people fill their own details from saved data. Only these tokens are allowed.
 */
export const AUTOCOMPLETE_TOKENS = [
  "name",
  "given-name",
  "additional-name",
  "family-name",
  "nickname",
  "email",
  "tel",
  "bday",
  "street-address",
  "address-line1",
  "address-line2",
  "address-level2",
  "address-level1",
  "postal-code",
  "country-name",
  "organization",
  "organization-title",
  "sex",
  "language",
] as const;
const autocompleteSchema = z.enum(AUTOCOMPLETE_TOKENS);

/** A date bound: a literal `YYYY-MM-DD` or an expression such as `today()`. */
const dateBoundSchema = z.string().min(1).max(1000);

const fieldBase = {
  id: idSchema,
  label: z.string().min(1).max(1000),
  description: z.string().max(5000).optional(),
  visibleIf: expressionSchema.optional(),
  width: z.enum(["full", "half"]).optional(),
};

const answerableBase = {
  ...fieldBase,
  required: z.boolean().optional(),
  requiredIf: expressionSchema.optional(),
  validations: z.array(validationRuleSchema).max(20).optional(),
  prefill: prefillSchema.optional(),
};

const lengthProps = {
  minLength: z.int().min(0).max(100_000).optional(),
  maxLength: z.int().min(1).max(100_000).optional(),
};

export const textFieldSchema = z.strictObject({
  ...answerableBase,
  type: z.literal("text"),
  placeholder: z.string().max(200).optional(),
  autocomplete: autocompleteSchema.optional(),
  ...lengthProps,
  pattern: z.string().min(1).max(200).optional(),
  patternMessage: z.string().max(500).optional(),
});

export const longTextFieldSchema = z.strictObject({
  ...answerableBase,
  type: z.literal("long_text"),
  placeholder: z.string().max(200).optional(),
  ...lengthProps,
  rows: z.int().min(2).max(30).optional(),
});

export const numberFieldSchema = z.strictObject({
  ...answerableBase,
  type: z.literal("number"),
  placeholder: z.string().max(200).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().positive().optional(),
  integer: z.boolean().optional(),
  prefix: z.string().max(10).optional(),
  suffix: z.string().max(10).optional(),
});

export const emailFieldSchema = z.strictObject({
  ...answerableBase,
  type: z.literal("email"),
  placeholder: z.string().max(200).optional(),
  autocomplete: autocompleteSchema.optional(),
  maxLength: z.int().min(3).max(320).optional(),
});

export const phoneFieldSchema = z.strictObject({
  ...answerableBase,
  type: z.literal("phone"),
  placeholder: z.string().max(200).optional(),
  autocomplete: autocompleteSchema.optional(),
  defaultCountry: z.string().regex(/^[A-Z]{2}$/, "Use a two-letter country code, e.g. US.").optional(),
  /** Refuse what isn't a real number. Otherwise it's kept as typed. */
  strict: z.boolean().optional(),
});

export const dateFieldSchema = z.strictObject({
  ...answerableBase,
  type: z.literal("date"),
  autocomplete: autocompleteSchema.optional(),
  min: dateBoundSchema.optional(),
  max: dateBoundSchema.optional(),
});

const timeSchema = z.string().regex(TIME_PATTERN, "Use a 24-hour time, e.g. 09:30.");

export const timeFieldSchema = z.strictObject({
  ...answerableBase,
  type: z.literal("time"),
  min: timeSchema.optional(),
  max: timeSchema.optional(),
});

/** A score on a short scale: stars, 1 to 5, or 0 to 10 for "how likely are you to recommend us". */
export const ratingFieldSchema = z.strictObject({
  ...answerableBase,
  type: z.literal("rating"),
  /** Defaults to 1. Stars always start at 1. */
  min: z.int().min(0).max(1).optional(),
  /** Defaults to 5. */
  max: z.int().min(2).max(10).optional(),
  look: z.enum(["numbers", "stars"]).optional(),
  /** What the ends of the scale mean, e.g. "Not at all likely". */
  lowLabel: z.string().max(200).optional(),
  highLabel: z.string().max(200).optional(),
});

export const addressFieldSchema = z.strictObject({
  ...answerableBase,
  type: z.literal("address"),
  askCountry: z.boolean().optional(),
  /** Lets browsers fill in the person's own address. Leave off for someone else's. */
  autofill: z.boolean().optional(),
});

/** A typed name, and a drawing for those who want to add one. Never only a drawing: not everyone can draw. */
export const signatureFieldSchema = z.strictObject({
  ...answerableBase,
  type: z.literal("signature"),
  /** Leaves out the box to draw in. */
  typedOnly: z.boolean().optional(),
});

const choiceProps = {
  options: z.array(optionSchema).min(1).max(500),
};

export const singleChoiceFieldSchema = z.strictObject({
  ...answerableBase,
  type: z.literal("single_choice"),
  ...choiceProps,
  allowOther: z.boolean().optional(),
});

export const multiChoiceFieldSchema = z.strictObject({
  ...answerableBase,
  type: z.literal("multi_choice"),
  ...choiceProps,
  allowOther: z.boolean().optional(),
  minSelected: z.int().min(0).max(500).optional(),
  maxSelected: z.int().min(1).max(500).optional(),
});

export const dropdownFieldSchema = z.strictObject({
  ...answerableBase,
  type: z.literal("dropdown"),
  ...choiceProps,
  searchable: z.boolean().optional(),
});

export const rankingFieldSchema = z.strictObject({
  ...answerableBase,
  type: z.literal("ranking"),
  options: z.array(optionSchema).min(2).max(20),
});

export const checkboxFieldSchema = z.strictObject({
  ...answerableBase,
  type: z.literal("checkbox"),
  checkedLabel: z.string().max(1000).optional(),
});

export const fileFieldSchema = z.strictObject({
  ...answerableBase,
  type: z.literal("file"),
  accept: z
    .array(z.string().regex(/^(\.[A-Za-z0-9]{1,16}|[a-z]+\/([a-z0-9.+-]+|\*))$/i, "Use a MIME type (application/pdf, image/*) or an extension (.pdf)."))
    .max(50)
    .optional(),
  maxSizeMb: z.number().positive().max(1024).optional(),
  maxFiles: z.int().min(1).max(20).optional(),
});

export const calculatedFieldSchema = z.strictObject({
  ...fieldBase,
  type: z.literal("calculated"),
  expr: expressionSchema,
  format: z.enum(["number", "currency", "percent", "date", "text"]).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/, "Use a three-letter currency code, e.g. USD.").optional(),
  display: z.enum(["shown", "hidden"]).optional(),
});

export const contentFieldSchema = z.strictObject({
  id: idSchema,
  type: z.literal("content"),
  label: z.string().max(1000).optional(),
  body: z.string().min(1).max(20_000),
  visibleIf: expressionSchema.optional(),
  width: z.enum(["full", "half"]).optional(),
});

/**
 * Never shown to the respondent: filled from the form's link, such as `?utm_source=…`, and
 * kept with the response. Whoever fills in the form could change it, so it's no proof of anything.
 */
export const hiddenFieldSchema = z.strictObject({
  id: idSchema,
  type: z.literal("hidden"),
  /** What the team sees it called. */
  label: z.string().min(1).max(1000),
  /** The query parameter to read. Defaults to the field's ID. */
  prefill: prefillSchema.pick({ param: true, locked: true }).optional(),
});

/** Every field type that can appear inside a repeating group (all but `group` and `hidden`). */
export const leafFieldSchema = z.discriminatedUnion("type", [
  textFieldSchema,
  longTextFieldSchema,
  numberFieldSchema,
  emailFieldSchema,
  phoneFieldSchema,
  dateFieldSchema,
  singleChoiceFieldSchema,
  multiChoiceFieldSchema,
  dropdownFieldSchema,
  checkboxFieldSchema,
  fileFieldSchema,
  timeFieldSchema,
  ratingFieldSchema,
  rankingFieldSchema,
  addressFieldSchema,
  signatureFieldSchema,
  calculatedFieldSchema,
  contentFieldSchema,
]);

export const groupFieldSchema = z.strictObject({
  id: idSchema,
  type: z.literal("group"),
  label: z.string().min(1).max(1000),
  description: z.string().max(5000).optional(),
  visibleIf: expressionSchema.optional(),
  required: z.boolean().optional(),
  requiredIf: expressionSchema.optional(),
  validations: z.array(validationRuleSchema).max(20).optional(),
  width: z.enum(["full", "half"]).optional(),
  fields: z.array(leafFieldSchema).min(1).max(100),
  minRows: z.int().min(0).max(1000).optional(),
  maxRows: z.int().min(1).max(1000).optional(),
  addLabel: z.string().max(200).optional(),
  rowLabel: z.string().max(500).optional(),
});

export const fieldSchema = z.discriminatedUnion("type", [
  textFieldSchema,
  longTextFieldSchema,
  numberFieldSchema,
  emailFieldSchema,
  phoneFieldSchema,
  dateFieldSchema,
  singleChoiceFieldSchema,
  multiChoiceFieldSchema,
  dropdownFieldSchema,
  checkboxFieldSchema,
  fileFieldSchema,
  timeFieldSchema,
  ratingFieldSchema,
  rankingFieldSchema,
  addressFieldSchema,
  signatureFieldSchema,
  calculatedFieldSchema,
  contentFieldSchema,
  hiddenFieldSchema,
  groupFieldSchema,
]);

export type Option = z.infer<typeof optionSchema>;
export type ValidationRule = z.infer<typeof validationRuleSchema>;
export type TextField = z.infer<typeof textFieldSchema>;
export type LongTextField = z.infer<typeof longTextFieldSchema>;
export type NumberField = z.infer<typeof numberFieldSchema>;
export type EmailField = z.infer<typeof emailFieldSchema>;
export type PhoneField = z.infer<typeof phoneFieldSchema>;
export type DateField = z.infer<typeof dateFieldSchema>;
export type SingleChoiceField = z.infer<typeof singleChoiceFieldSchema>;
export type MultiChoiceField = z.infer<typeof multiChoiceFieldSchema>;
export type DropdownField = z.infer<typeof dropdownFieldSchema>;
export type CheckboxField = z.infer<typeof checkboxFieldSchema>;
export type FileField = z.infer<typeof fileFieldSchema>;
export type TimeField = z.infer<typeof timeFieldSchema>;
export type RatingField = z.infer<typeof ratingFieldSchema>;
export type RankingField = z.infer<typeof rankingFieldSchema>;
export type AddressField = z.infer<typeof addressFieldSchema>;
export type SignatureField = z.infer<typeof signatureFieldSchema>;
export type HiddenField = z.infer<typeof hiddenFieldSchema>;
export type CalculatedField = z.infer<typeof calculatedFieldSchema>;
export type ContentField = z.infer<typeof contentFieldSchema>;
export type GroupField = z.infer<typeof groupFieldSchema>;
export type LeafField = z.infer<typeof leafFieldSchema>;
export type Field = z.infer<typeof fieldSchema>;
export type FieldType = Field["type"];
export type ChoiceField = SingleChoiceField | MultiChoiceField | DropdownField;

export const FIELD_TYPES = [
  "text",
  "long_text",
  "number",
  "email",
  "phone",
  "date",
  "single_choice",
  "multi_choice",
  "dropdown",
  "checkbox",
  "file",
  "time",
  "rating",
  "ranking",
  "address",
  "signature",
  "calculated",
  "content",
  "hidden",
  "group",
] as const satisfies readonly FieldType[];

export function isChoiceField(field: Field): field is ChoiceField {
  return field.type === "single_choice" || field.type === "multi_choice" || field.type === "dropdown";
}

/** Fields with a list of options: choices, and rankings, whose answer is all of them in order. */
export function hasOptions(field: Field): field is ChoiceField | RankingField {
  return isChoiceField(field) || field.type === "ranking";
}

type AnyField = z.infer<typeof fieldSchema>;
export type PrefillableField = Extract<AnyField, { type: "text" | "long_text" | "number" | "email" | "phone" | "date" | "time" | "single_choice" | "multi_choice" | "dropdown" | "checkbox" | "rating" | "hidden" }>;
const PREFILLABLE: readonly string[] = ["text", "long_text", "number", "email", "phone", "date", "time", "single_choice", "multi_choice", "dropdown", "checkbox", "rating", "hidden"];

/**
 * Whether a link can fill in this question. Not a box that has to be ticked, which is
 * how people agree to things: they do that themselves, as they do signing.
 */
export function canPrefill(field: Field): field is PrefillableField {
  return PREFILLABLE.includes(field.type) && !(field.type === "checkbox" && (field.required || field.requiredIf));
}

/** Filled in by a signed link and by nothing else. */
export const isLocked = (field: Field): boolean => "prefill" in field && field.prefill?.locked === true;

/** The lowest and highest score someone can give. */
export function ratingScale(field: RatingField): { min: number; max: number } {
  return { min: field.look === "stars" ? 1 : (field.min ?? 1), max: field.max ?? 5 };
}

/** Fields whose value is stored in a response (everything but `content`). */
export function storesValue(field: Field): boolean {
  return field.type !== "content";
}

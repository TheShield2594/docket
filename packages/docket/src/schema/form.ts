import { z } from "zod";
import { expressionSchema, fieldSchema, idSchema } from "./fields";

/** Version of the Docket definition format itself (not a form's published version). */
export const CURRENT_SCHEMA_VERSION = 1 as const;

/** Workflow stages a response moves through while it is open. */
export const DEFAULT_STATUSES = ["new", "in_review"] as const;
/** Decisions a caseworker can record. Kept separately from the stage, and kept when the response is closed. */
export const DEFAULT_OUTCOMES = ["approved", "rejected"] as const;
/** Inbox groups derived from `outcome` and `closedAt` (and "all"). A form can't use these as a status or outcome ID. */
export const RESERVED_DOCKET_IDS = ["all", "decided", "closed"] as const;

export const sectionSchema = z.strictObject({
  id: idSchema,
  title: z.string().max(500).optional(),
  description: z.string().max(5000).optional(),
  visibleIf: expressionSchema.optional(),
  fields: z.array(fieldSchema).max(500),
});

export const pageSchema = z.strictObject({
  id: idSchema,
  title: z.string().max(500).optional(),
  visibleIf: expressionSchema.optional(),
  sections: z.array(sectionSchema).min(1).max(100),
});

function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const hexColor = z.string().regex(/^#[0-9A-Fa-f]{6}$/, "Use a six-digit hex colour, e.g. #2F5D50.");

/** One of several people who fill in a response, one after another. */
export const personSchema = z.strictObject({
  id: idSchema,
  /** What they're called, on the form and in the inbox, e.g. "Employer". */
  label: z.string().trim().min(1).max(100),
  /** The sections they fill in. Each section with anything in it belongs to exactly one person. */
  sections: z.array(idSchema).max(1000).default([]),
  /** They can read all that was answered before them. Otherwise only what their own questions use is sent to them. */
  seesEarlier: z.boolean().default(false),
  /** The stage a response moves on to once they've sent their part. */
  moveTo: idSchema.optional(),
});

export const settingsSchema = z.strictObject({
  display: z
    .strictObject({
      /** "auto": scroll for one page, steps for several. "one_at_a_time": a question to a screen. Only how it looks: the same questions, checks and answers. */
      mode: z.enum(["auto", "one_at_a_time"]).default("auto"),
      progress: z.enum(["steps", "bar", "none"]).default("steps"),
    })
    .prefault({}),
  /** IANA time zone used by `today()`. Defaults to the workspace's. */
  timezone: z.string().refine(isTimeZone, { message: "Unknown time zone." }).optional(),
  saveAndResume: z
    .strictObject({
      enabled: z.boolean().default(true),
      expiresDays: z.int().min(1).max(365).default(30),
    })
    .prefault({}),
  respondentEdit: z
    .strictObject({
      enabled: z.boolean().default(false),
      /** Respondents can edit until the response reaches this status. Editing also stops once an outcome is recorded or the response is closed. */
      untilStatus: z.string().optional(),
    })
    .prefault({}),
  receipt: z
    .strictObject({
      enabled: z.boolean().default(false),
      includeAnswers: z.boolean().default(true),
      /** Emails the receipt to the answer of an email question, so whoever leaves that blank isn't sent one. Null for off. */
      email: z
        .strictObject({
          fieldId: idSchema,
          subject: z.string().max(200).regex(/^[^\r\n]*$/, "A subject is one line.").optional(),
          intro: z.string().max(2000).optional(),
        })
        .nullable()
        .default(null),
    })
    .prefault({}),
  confirmation: z
    .strictObject({
      title: z.string().min(1).max(500).default("Thank you"),
      message: z.string().max(5000).default("Your response has been recorded."),
      redirectUrl: z.url({ protocol: /^https?$/ }).nullable().default(null),
    })
    .prefault({}),
  retention: z
    .strictObject({
      /** Delete responses this many days after submission. `null` keeps them. */
      deleteAfterDays: z.int().min(1).max(3650).nullable().default(null),
    })
    .prefault({}),
  spam: z
    .strictObject({
      honeypot: z.boolean().default(true),
      rateLimitPerHour: z.int().min(1).max(10_000).default(20),
      captcha: z.enum(["none", "altcha"]).default("none"),
    })
    .prefault({}),
  /** Who fills in what, in order. Empty when one person fills in everything. */
  participants: z.array(personSchema).max(10).default([]),
  /** Showing the form inside a page of another site. */
  embed: z
    .strictObject({
      enabled: z.boolean().default(false),
    })
    .prefault({}),
  /** Counting how far people get. Counts only, with nothing about anyone in them. */
  analytics: z
    .strictObject({
      enabled: z.boolean().default(true),
    })
    .prefault({}),
  branding: z
    .strictObject({
      /** "Made with Docket" footer. Free to turn off on every plan. */
      showFooter: z.boolean().default(true),
    })
    .prefault({}),
  docket: z
    .strictObject({
      statuses: z.array(idSchema).min(1).max(20).default([...DEFAULT_STATUSES]),
      outcomes: z.array(idSchema).min(1).max(20).default([...DEFAULT_OUTCOMES]),
      /** Outcomes that can't be recorded without a reason. */
      reasonRequiredFor: z.array(idSchema).max(20).default(["rejected"]),
      /** How many days a response should wait at a stage, by stage. Ones past it are pointed out in the inbox. */
      targetDays: z.record(idSchema, z.int().min(1).max(365)).optional(),
      defaultAssignee: z.string().max(200).nullable().default(null),
    })
    .prefault({}),
});

export const themeSchema = z.strictObject({
  colors: z
    .strictObject({
      primary: hexColor.default("#2F5D50"),
      background: hexColor.default("#FFFFFF"),
      surface: hexColor.default("#F6F7F5"),
      text: hexColor.default("#1B1F1D"),
      muted: hexColor.default("#5B635F"),
      error: hexColor.default("#B3261E"),
    })
    .prefault({}),
  /** "system" or the ID of a font self-hosted on the platform. Never a third-party font URL. */
  font: z.string().regex(/^[a-z0-9-]{1,64}$/).default("system"),
  radius: z.enum(["none", "sm", "md", "lg"]).default("md"),
  logo: z
    .strictObject({
      fileId: z.string().min(1).max(200),
      /** What it says, for people who can't see it. */
      alt: z.string().max(200),
      /** It adds nothing to the form's title, so it can go without `alt`. */
      decorative: z.literal(true).optional(),
      /** Its size, so that the page doesn't jump as it loads. */
      width: z.int().min(1).max(10_000).optional(),
      height: z.int().min(1).max(10_000).optional(),
    })
    .optional(),
});

export const formDefinitionSchema = z.strictObject({
  schemaVersion: z.literal(CURRENT_SCHEMA_VERSION),
  title: z.string().min(1).max(200),
  description: z.string().max(5000).optional(),
  pages: z.array(pageSchema).min(1).max(100),
  settings: settingsSchema.prefault({}),
  theme: themeSchema.prefault({}),
});

export type Section = z.infer<typeof sectionSchema>;
export type Page = z.infer<typeof pageSchema>;
export type FormSettings = z.infer<typeof settingsSchema>;
export type Person = z.infer<typeof personSchema>;
export type DocketSettings = FormSettings["docket"];
export type Theme = z.infer<typeof themeSchema>;
/** A parsed form definition, with defaults applied. */
export type FormDefinition = z.output<typeof formDefinitionSchema>;
/** A form definition as written or imported (defaults may be omitted). */
export type FormDefinitionInput = z.input<typeof formDefinitionSchema>;

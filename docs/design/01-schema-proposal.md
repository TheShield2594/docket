# Docket: form definition and response schema (proposal)

Status: **approved** (all recommendations in §6 accepted). Implemented in `packages/docket/src/schema` and `src/logic`.

This covers step 1: the JSON shape of a form definition and of a response, the
expression language used for logic, and an example form with a repeating group
and conditional logic. Choices that are hard to reverse are marked **[DECIDE]**,
and all of them are listed again at the end.

---

## 1. Principles

1. **One definition drives everything.** The builder edits it, and the renderer,
   validator, logic engine and exporters read it. No layout or logic lives
   anywhere else.
2. **The definition is portable.** The JSON you export has no workspace IDs,
   user IDs, timestamps or database IDs. It can be committed to git and imported
   into another workspace or instance unchanged. Ownership, versions and
   timestamps live on the database record that wraps it (§5).
3. **Field IDs are the data keys and never change once published.** Labels,
   help text and order can change freely.
4. **Responses mirror the schema.** Data is nested JSON keyed by field ID, with
   repeating groups as arrays of row objects. Pages and sections are layout
   only, so moving a field to another page does not move its data.
5. **The format is versioned.** `schemaVersion` is the version of the Docket
   format itself (starting at `1`), so we can migrate old definitions later. It
   is separate from a form's own published version number.

---

## 2. Form definition

### 2.1 Top level

```jsonc
{
  "schemaVersion": 1,
  "title": "Household benefits application",
  "description": "Optional intro text, shown above the first page.",
  "settings": { /* §2.6 */ },
  "theme":    { /* §2.7 */ },
  "pages": [ /* Page[] — at least one */ ]
}
```

### 2.2 Pages and sections

```jsonc
// Page
{
  "id": "about_you",            // stable, unique among pages
  "title": "About you",          // optional; shown in the step indicator
  "visibleIf": "<expr>",         // optional; a hidden page is skipped
  "sections": [ /* Section[] */ ]
}

// Section: rendered as <fieldset> + <legend> when it has a title
{
  "id": "contact",
  "title": "Contact details",    // optional
  "description": "…",            // optional, supports {{piping}}
  "visibleIf": "<expr>",
  "fields": [ /* Field[] */ ]
}
```

One page renders as a classic scrolling form. Two or more pages render as
steps with a progress indicator, and Back always works. One question at a time
(phase 3) is a display mode in `settings.display`, not a separate structure.

### 2.3 Field: common properties

Every field has:

| Property | Type | Notes |
|---|---|---|
| `id` | string | **Data key.** `^[a-z][a-z0-9_]{0,63}$`, unique across the whole form, including fields inside repeating groups. Names starting `_` or `$` are reserved. **[DECIDE-1]** |
| `type` | string | One of the types in §2.4 |
| `label` | string | Display only. Supports `{{piping}}` |
| `description` | string? | Help text under the label. Supports piping |
| `placeholder` | string? | Text-like inputs only |
| `autocomplete` | token? | Text, email, phone and date only. What the answer is (`given-name`, `email`, `tel`, `bday`, `postal-code`, …) so browsers can fill people's own details and assistive tech can describe the field (WCAG 1.3.5). A fixed list of HTML tokens |
| `required` | boolean? | Default `false` |
| `requiredIf` | expr? | Required only when the expression is true. If both are set, `required: true` wins |
| `visibleIf` | expr? | Hidden fields are not validated, and their values are dropped on submit **[DECIDE-4]** |
| `validations` | `{ expr, message }[]`? | Cross-field rules, e.g. `end_date >= start_date` |
| `prefill` | `{ param?, user?, locked? }`? | Where an answer to begin with comes from: a URL parameter, the signed-in person's `email` or `name`, or with `locked` only a signed link. See **Prefilled answers** below |
| `width` | `"full" \| "half"`? | Layout hint only |

**How IDs work in the builder:** when you add a field, the builder suggests an
ID from the label (`"First name"` becomes `first_name`). You can edit it
**until the form is first published**, and the builder updates every expression
that refers to it. After that it is frozen. Renaming the label never touches
the ID.

### 2.4 Field types

| `type` | Extra properties | Stored value |
|---|---|---|
| `text` | `minLength`, `maxLength`, `pattern` + `patternMessage` | string |
| `long_text` | `minLength`, `maxLength`, `rows` | string |
| `number` | `min`, `max`, `step`, `integer`, `prefix`, `suffix` | number |
| `email` | `maxLength` | string (trimmed, lowercased domain) |
| `phone` | `defaultCountry` (ISO 3166 alpha-2) | string, as entered; normalised E.164 alongside as `<id>_e164` if it's a possible number, added by the server **[DECIDE-5]** |
| `date` | `min`, `max` (literal `YYYY-MM-DD` or an expression such as `today()`) | `"YYYY-MM-DD"` string, no time zone |
| `single_choice` | `options`, `allowOther` | option `value` (string) |
| `multi_choice` | `options`, `allowOther`, `minSelected`, `maxSelected` | string[] of option values |
| `dropdown` | `options`, `searchable` | option `value` (string) |
| `checkbox` | `checkedLabel` (e.g. "I agree") | boolean |
| `file` | `accept` (MIME types/extensions), `maxSizeMb`, `maxFiles` | `FileRef[]` (always an array) |
| `group` | `fields`, `minRows`, `maxRows`, `addLabel`, `rowLabel` | `Row[]` (see below) |
| `calculated` | `expr`, `format` (`number`/`currency`/`percent`/`date`/`text`), `currency`, `display` (`shown`/`hidden`) | the computed value |
| `content` | `body` (markdown subset + piping) | nothing stored (display only) |
| `time` | `min`, `max` (24-hour `HH:MM`) | `"HH:MM"` string, no time zone |
| `rating` | `min` (0 or 1), `max` (2 to 10), `look` (`numbers`/`stars`), `lowLabel`, `highLabel` | number |
| `ranking` | `options` (2 to 20) | string[] of every option value, first choice first |
| `address` | `askCountry`, `autofill` | `{ line1, line2?, city, region?, postcode?, country? }` |
| `signature` | `typedOnly` | `{ name, drawing? }`: the typed name, always asked for, and an SVG path of straight lines |
| `hidden` | `prefill.param` (defaults to the field's ID) | string, up to 500 characters |

**Hidden fields** are never shown to the respondent. They're filled from the
form's link (`/f/apply?utm_source=news`), saved with the response, and shown to
the team apart from the answers, under "Not shown to the respondent". Their IDs
are listed in the response's `prefilledFields`. Anyone can change a link, so
they say where someone probably came from and prove nothing. They can't go in a
repeating group.

**Prefilled answers.** A question with `prefill` can be filled in when the form
opens. In order, the first of these that has an answer the question accepts:

1. a **signed link**, `?p=<answers>.<signature>`: the answers are JSON by field ID
   in base64url, and the signature is the HMAC-SHA256 of that base64url text with
   the form's own key, also in base64url, without padding. Editors see the key on the form's
   page and can replace it, which stops the links signed before it from working;
2. the parameter named by `param`. Choices take option values, `multi_choice`
   several with commas between, `checkbox` `true` or `false`;
3. with `user`, the account of whoever is signed in to Docket. Never in a form
   shown on another site.

What a question wouldn't accept is ignored without an error. Rules and limits
that depend on other answers are left until the form is sent. Questions in
repeating groups, files, rankings, addresses, signatures and boxes that have to be
ticked can't be prefilled: signing and agreeing are for people to do themselves.

With `locked`, only a signed link counts. The respondent sees the answer but gets
no control for it, and the server puts the signed answer in place of whatever
the browser sends, or leaves it empty if there's no valid signature. "Save and
finish later" keeps signed answers with the saved ones, as its link doesn't
carry them.

The page takes these parameters out of the address bar once it has them, so
reloading it starts an empty form: open the link again instead. They can
still be in a server's or proxy's log, and a signature hides nothing, so links
aren't the place for private details. `prefilledFields` records which answers were
prefilled and left as they were. For questions people can change that's what
their browser says; for locked ones it's certain.

**Options.** `{ "value": "in", "label": "Indiana" }`. The `value` is the stored
data and follows the same freeze rule as field IDs. Only the label is free to
change. With `allowOther`, the stored value is `"_other"` and the free text
goes in `<fieldId>_other`, a reserved sibling key.

**Repeating groups.** A `group` field contains its own `fields` list (any type
except `group` and `hidden` in v1; nested groups can come later without changing the format).
Each row is stored as an object with a stable row ID, so notes, revisions and
diffs can point at a row even after rows are reordered or deleted:

```json
"dependents": [
  { "_rowId": "r_k3f9", "dep_name": "Sam", "dep_dob": "2016-04-02" }
]
```

**FileRef.** Uploads go to platform storage first and the response stores only
a reference:
`{ "fileId": "fil_…", "name": "paystub.pdf", "size": 48211, "mimeType": "application/pdf" }`.

### 2.5 Logic: the expression language

Expressions are strings, parsed once into an AST by a small hand-written parser
and evaluated by a tree-walking interpreter. **No `eval`, no `Function`, no
property access beyond field paths, no loops or assignment.** The same package
runs in the browser and on the server, and the server's result is the one that
counts.

**Grammar (informal):**

- Literals: `12`, `3.5`, `"IN"` or `'IN'`, `true`, `false`, `null`, lists `["IN", "OH"]`
- Field references: `age`, `dependents` (a list of rows), `dependents.dep_age` (a list of values)
- Operators, highest precedence first: unary `-` · `* / %` · `+ -` · comparisons (`== != < <= > >= in`, `not in`) · `not` · `and` · `or`.
  So `not a == b` means `not (a == b)`. Comparisons don't chain: write `a < b and b < c`.
- `and`/`or` always give `true`/`false`. `null`, `false`, `0`, `""` and `[]` count as false.
- `+` also joins strings: `first_name + " " + last_name`
- Function calls from a fixed allow-list only (below)

**Scope inside a repeating group:** within a group's own fields, a bare name
refers to the current row first (`dep_age >= 5`), then to top-level fields.
`$index` gives the zero-based row index. Outside the group, `dependents` is the
list of rows and `dependents.dep_age` is the list of that column's values.

**Null semantics (never throws):** an unanswered or hidden field is `null`.
Comparisons involving `null` are `false`, except `== null` and `!= null`.
Arithmetic with `null` gives `null`. `and`/`or` treat `null` as false. A type
error such as `"abc" * 2` gives `null` and is reported in the logic tester. A
runtime error never crashes the form.

**Function allow-list (v1):**

| Function | Purpose |
|---|---|
| `empty(x)` | true for null, `""`, `[]` |
| `len(x)` | string length or list length |
| `count(list)` | number of non-empty items (`count(dependents)` = rows; `count(dependents.dep_school)` = rows that answered it) |
| `sum(list)`, `min(list)`, `max(list)`, `avg(list)` | aggregates over numbers; nulls skipped |
| `round(x, digits?)`, `floor(x)`, `ceil(x)`, `abs(x)` | numbers |
| `if(cond, a, b)` | conditional value |
| `contains(list_or_string, x)` | membership, e.g. multi-choice answers |
| `lower(s)`, `upper(s)`, `trim(s)` | strings |
| `today()` | current date (server time zone, or the form's `settings.timezone`) |
| `years_between(a, b)`, `days_between(a, b)` | date differences (whole units) |
| `date_add(d, n, "days" \| "months" \| "years")` | date arithmetic |
| `matches(s, "pattern")` | regex test. The pattern must be written in quotes and pass a safety check that rejects shapes that can backtrack catastrophically, such as `(a+)+`; input is capped at 5,000 characters |

**Choice values:** comparing a choice field with something that isn't one of
its option values (`state == "Indiana"` when the value is `"IN"`) is flagged as
a warning when you save, since it's the most likely logic mistake.

**Checks at save and publish time:** every expression must parse, every
identifier must resolve to a field in scope, calculated fields must not form a
cycle (a dependency graph, evaluated in topological order), and expressions are
limited to 1,000 characters and a nesting depth of 32. An expression that
refers to a field defined later in the form is allowed. Only cycles are rejected.

**Piping:** `{{ expr }}` inside `label`, `description`, `content.body` and the
confirmation message. Usually just a field ID (`{{first_name}}`), but any
expression works (`{{count(dependents)}}`). Output is always HTML-escaped. An
empty value renders as nothing.

**How the engine reads and stores answers** (`@platform/docket/engine`; the
browser and the server run the same code, and the server's result is the one
that's saved):

- **What logic sees.** An answer of the wrong type (a number sent as `"2400"`)
  reads as `null`, as if it weren't answered. A file field reads as the number
  of files uploaded, so `income_proof > 0` and `empty(income_proof)` both work.
  A hidden field reads as `null`. That includes every field of a hidden page,
  section or group.
- **Order.** Fields are worked out in dependency order, so a calculated field
  or condition can read a field defined later in the form. `required` /
  `requiredIf` are settled after every value is known.
- **Calculated values come from the server.** Whatever the browser sends for a
  calculated field is ignored and recomputed. Only plain values (number, text,
  true/false, date) are stored; a calculation that produces a list is shown but
  not saved.
- **What gets stored.** Only answers to visible fields. Hidden answers, content
  blocks and unknown keys are dropped, so changing an earlier answer can't leave
  stale data behind. Email addresses are stored trimmed, with the domain
  lowercased. The "Other" text (`<id>_other`) is kept only when "Other" is
  chosen. Group rows keep their `_rowId`.
- **Checks.** Only visible fields are checked, in form order, with an error key
  the error summary can link to (`email`, `dependents[0].dep_school`). A
  field's rules run once the field itself has a valid answer, and a rule fails
  only when it comes out exactly `false`. Comparisons with an empty field are
  `false`, so a rule that reads another optional field should guard it:
  `start == null or end >= start`. The logic tester points this out.
- **Answers in text.** `{{ first_name }}` works in labels, help text, content
  blocks, row names, the confirmation and the receipt email's introduction. A
  placeholder that's just a question's ID reads as people do: a choice's label
  instead of its value, a time as `2:30 PM`, an address on one line.
  Expressions such as `{{ len(name) }}` still see the stored value.
- **One page at a time.** "Continue" checks just that page's fields; Submit
  checks everything visible.

### 2.6 Settings

```jsonc
"settings": {
  "display": {
    "mode": "auto",                    // "auto" (scroll if one page, else steps); "one_at_a_time" reserved for phase 3
    "progress": "steps"                // "steps" | "bar" | "none"
  },
  "timezone": "America/Indiana/Indianapolis", // for today(); defaults to the workspace setting
  "saveAndResume": { "enabled": true, "expiresDays": 30 },
  "respondentEdit": { "enabled": false, "untilStatus": "in_review" },  // phase 2
  "receipt": { "enabled": false, "includeAnswers": true, "email": null },  // printable copy on the confirmation; email: { fieldId, subject?, intro? }
  "embed": { "enabled": false },       // whether other sites can show the form in a frame, at /embed/<slug>
  "confirmation": {
    "title": "Thanks, {{first_name}}",
    "message": "We'll review your application within 5 working days.",
    "redirectUrl": null
  },
  "retention": { "deleteAfterDays": null },                             // phase 2; null keeps responses
  "spam": { "honeypot": true, "rateLimitPerHour": 20, "captcha": "none" }, // "none" | "altcha" (self-hosted proof of work, solved in the background; no puzzle)
  "branding": { "showFooter": true },  // "Made with Docket"; free to turn off
  "docket": {
    "statuses": ["new", "in_review"],    // open workflow stages
    "outcomes": ["approved", "rejected"],// decisions; kept when a response is closed
    "reasonRequiredFor": ["rejected"],   // outcomes that need a written reason
    "defaultAssignee": null
  }
}
```

**Status, outcome and closed are separate (approved change, 2026-12-11).**
The original single list (new → in review → approved/rejected → done) lost the
decision when a response moved to "done". Caseworkers need both "what was
decided" and "is this finished", so a response now carries:

- `status`: its open stage, one of `docket.statuses` (default new, in review);
- `outcome`: the decision, one of `docket.outcomes`, or `null`;
- `outcomeReason`: required for outcomes in `docket.reasonRequiredFor`;
- `closedAt`: set when the case is closed. Closing never clears the outcome.

The inbox groups responses as **New · In review · Decided · Closed** (see
`docketGroup()`); `all`, `decided` and `closed` are reserved and can't be used as
a status or outcome ID. Recording an outcome is confirmed, can be undone for 10
seconds, and only then sends any notification to the applicant. Storing the lists
per form means custom stages and outcomes need no data migration; the v1 UI uses
the defaults.

### 2.7 Theme (design tokens)

```jsonc
"theme": {
  "colors": { "primary": "#2F5D50", "background": "#FFFFFF", "surface": "#F6F7F5",
              "text": "#1B1F1D", "muted": "#5B635F", "error": "#B3261E" },
  "font": "system",          // "system" | a font self-hosted on the platform (no Google Fonts)
  "radius": "md",            // "none" | "sm" | "md" | "lg"
  "logo": { "fileId": "fil_…", "alt": "Acme Housing" }
}
```

The builder checks text/background contrast against WCAG AA and warns before
you publish a theme that fails.

---

## 3. Response

A response is one record per submission (or per in-progress attempt). The
portable part is `data`, and everything else is docket metadata.

```jsonc
{
  "id": "rsp_01JF…",                 // ULID: sortable by creation time
  "formId": "frm_01JE…",
  "formVersion": 3,                  // the published version it was filled against; never changes
  "workspaceId": "wsp_…",

  "state": "submitted",              // filling lifecycle: "partial" | "submitted"
  "status": "in_review",             // open workflow stage; set only once submitted
  "outcome": null,                   // "approved" | "rejected" | null (undecided)
  "outcomeReason": null,             // required for "rejected"
  "closedAt": null,                  // set when closed; keeps status and outcome
  "assigneeId": "usr_…",             // a workspace member, or null
  "revision": 1,                     // increments on each respondent edit (phase 2)

  "data": { /* keyed by field ID; see example in §4.2 */ },

  "participants": [                  // phase 3 multi-party; v1 always has exactly one
    {
      "id": "prt_…",
      "role": "respondent",          // later: "signer", "reviewer", …
      "userId": null,                // set if they were signed in
      "email": "ada@example.com",    // only if given (receipt/resume), otherwise null
      "fieldScope": null             // later: which fields this participant may fill
    }
  ],

  "meta": {
    "startedAt": "2026-12-11T15:02:11Z",
    "submittedAt": "2026-12-11T15:09:40Z",
    "lastSavedAt": "2026-12-11T15:09:40Z",
    "lastPageId": "review",          // used for drop-off analytics
    "prefilledFields": ["email"],
    "redactedFields": [],            // answers an admin took out for good
    "overLimit": false               // true if saved after the workspace passed a plan limit
  }
}
```

Stored alongside, not inside, the response (each is its own collection; see §5):

- **Revisions:** the full `data` snapshot for each earlier revision, so an edit
  never overwrites.
- **Activity log:** append-only events: `submitted`, `status_changed`,
  `outcome_recorded` (with reason and whether the applicant was notified),
  `outcome_undone`, `closed`, `reopened`, `assigned`, `note_added`, `edited`, `exported`, `webhook_delivered`/`failed`.
- **Notes:** internal comments, never shown to the respondent.
- **Resume tokens:** only a hash of the token is stored, with an expiry. The
  link is shown once to the respondent, to copy, and can be emailed (see `docs/platform-mail.md`).

**Data rules:**

- An unanswered field is **absent** from `data`, not `null`.
- Calculated fields **are stored**. The server recomputes them on submit and
  ignores the client's values, so exports and the docket view never have to
  re-run logic.
- Hidden fields (by `visibleIf`) are **dropped on submit**. **[DECIDE-4]**
- `content` fields store nothing.
- On submit the server loads the exact `formVersion`, re-runs all logic, and
  validates. The client's validation is only for convenience.
- Privacy: no IP address or user agent is stored on the response. Rate limiting
  uses a short-lived, salted hash of the IP held in memory or cache, never with
  the response.

---

## 4. Example

### 4.1 Form definition

A household benefits application. It has a calculated age, a note shown only
to Indiana residents aged 65 or over, a repeating "dependents" group with
per-row logic, totals across the group, a conditionally required upload, and
a piped confirmation.

```json
{
  "schemaVersion": 1,
  "title": "Household benefits application",
  "description": "Takes about 10 minutes. You can save and come back later.",
  "pages": [
    {
      "id": "about_you",
      "title": "About you",
      "sections": [
        {
          "id": "applicant",
          "title": "Applicant",
          "fields": [
            { "id": "first_name", "type": "text", "label": "First name", "required": true, "maxLength": 100, "width": "half" },
            { "id": "last_name", "type": "text", "label": "Last name", "required": true, "maxLength": 100, "width": "half" },
            { "id": "email", "type": "email", "label": "Email", "required": true, "prefill": { "param": "email", "user": "email" } },
            { "id": "phone", "type": "phone", "label": "Phone", "defaultCountry": "US" },
            { "id": "date_of_birth", "type": "date", "label": "Date of birth", "required": true, "max": "today()" },
            { "id": "age", "type": "calculated", "label": "Age", "expr": "years_between(date_of_birth, today())", "format": "number", "display": "hidden" },
            {
              "id": "state", "type": "dropdown", "label": "State", "required": true, "searchable": true,
              "options": [
                { "value": "IL", "label": "Illinois" },
                { "value": "IN", "label": "Indiana" },
                { "value": "OH", "label": "Ohio" }
              ]
            },
            {
              "id": "senior_note", "type": "content",
              "visibleIf": "age >= 65 and state == \"IN\"",
              "body": "Because you're 65 or over and live in Indiana, you may also qualify for the senior utility credit. We'll check this for you."
            }
          ]
        }
      ]
    },
    {
      "id": "household",
      "title": "Your household",
      "sections": [
        {
          "id": "dependents_section",
          "title": "Dependents",
          "description": "Thanks, {{first_name}}. Now tell us who lives with you.",
          "fields": [
            {
              "id": "has_dependents", "type": "single_choice", "label": "Does anyone depend on you financially?", "required": true,
              "options": [ { "value": "yes", "label": "Yes" }, { "value": "no", "label": "No" } ]
            },
            {
              "id": "dependents", "type": "group", "label": "Dependents",
              "visibleIf": "has_dependents == \"yes\"",
              "minRows": 1, "maxRows": 12,
              "addLabel": "Add another dependent",
              "rowLabel": "Dependent {{$index + 1}}",
              "fields": [
                { "id": "dep_name", "type": "text", "label": "Full name", "required": true },
                {
                  "id": "dep_relationship", "type": "dropdown", "label": "Relationship", "required": true,
                  "options": [
                    { "value": "child", "label": "Child" },
                    { "value": "partner", "label": "Partner" },
                    { "value": "parent", "label": "Parent" },
                    { "value": "other", "label": "Other" }
                  ]
                },
                { "id": "dep_dob", "type": "date", "label": "Date of birth", "required": true, "max": "today()" },
                { "id": "dep_age", "type": "calculated", "label": "Age", "expr": "years_between(dep_dob, today())", "format": "number", "display": "hidden" },
                {
                  "id": "dep_school", "type": "text", "label": "School attended",
                  "visibleIf": "dep_relationship == \"child\" and dep_age >= 5 and dep_age < 18",
                  "required": true
                }
              ]
            },
            {
              "id": "household_size", "type": "calculated", "label": "Household size",
              "expr": "1 + count(dependents)", "format": "number", "display": "shown"
            }
          ]
        },
        {
          "id": "income_section",
          "title": "Income",
          "fields": [
            { "id": "monthly_income", "type": "number", "label": "Total monthly household income", "required": true, "min": 0, "prefix": "$" },
            {
              "id": "income_per_person", "type": "calculated", "label": "Income per person",
              "expr": "round(monthly_income / household_size, 2)", "format": "currency", "currency": "USD", "display": "shown"
            },
            {
              "id": "income_proof", "type": "file", "label": "Proof of income",
              "description": "A recent pay stub or benefits letter.",
              "requiredIf": "monthly_income > 0",
              "accept": ["application/pdf", "image/jpeg", "image/png"], "maxSizeMb": 10, "maxFiles": 3
            }
          ]
        }
      ]
    },
    {
      "id": "review",
      "title": "Consent",
      "sections": [
        {
          "id": "consent_section",
          "fields": [
            {
              "id": "consent", "type": "checkbox", "label": "Consent", "required": true,
              "checkedLabel": "I confirm the information above is true and complete."
            }
          ]
        }
      ]
    }
  ],
  "settings": {
    "display": { "mode": "auto", "progress": "steps" },
    "timezone": "America/Indiana/Indianapolis",
    "saveAndResume": { "enabled": true, "expiresDays": 30 },
    "confirmation": {
      "title": "Thanks, {{first_name}}",
      "message": "We've received your application for a household of {{household_size}}. We'll be in touch within 5 working days."
    },
    "spam": { "honeypot": true, "rateLimitPerHour": 20, "captcha": "none" },
    "branding": { "showFooter": true },
    "docket": { "statuses": ["new", "in_review"], "outcomes": ["approved", "rejected"], "reasonRequiredFor": ["rejected"], "defaultAssignee": null }
  },
  "theme": {
    "colors": { "primary": "#2F5D50", "background": "#FFFFFF", "surface": "#F6F7F5", "text": "#1B1F1D", "muted": "#5B635F", "error": "#B3261E" },
    "font": "system",
    "radius": "md"
  }
}
```

Points worth noticing:

- `dep_school` is required, but only when it is visible. A hidden field is never
  required, so per-row logic needs no `requiredIf`.
- `household_size` and `income_per_person` read across the group with `count()`.
  If `has_dependents` is "no", the group is hidden, its value is `null`, and
  `count(null)` is `0`.
- `senior_note` is a `content` field. It shows or hides but stores nothing.

### 4.2 A matching response

```json
{
  "id": "rsp_01JFA8Q7ZK4M2V9XWJ3T6B1C0D",
  "formId": "frm_01JE2N5R8P0S7Y3H6K9M4Q1W2X",
  "formVersion": 3,
  "workspaceId": "wsp_01J9…",
  "state": "submitted",
  "status": "new",
  "outcome": null,
  "outcomeReason": null,
  "closedAt": null,
  "assigneeId": null,
  "revision": 1,
  "data": {
    "first_name": "Ada",
    "last_name": "Okafor",
    "email": "ada@example.com",
    "phone": "+13175550142",
    "date_of_birth": "1958-03-14",
    "age": 68,
    "state": "IN",
    "has_dependents": "yes",
    "dependents": [
      { "_rowId": "r_k3f9", "dep_name": "Sam Okafor", "dep_relationship": "child", "dep_dob": "2014-09-02", "dep_age": 12, "dep_school": "Northview Middle" },
      { "_rowId": "r_p81x", "dep_name": "Grace Okafor", "dep_relationship": "parent", "dep_dob": "1931-01-20", "dep_age": 95 }
    ],
    "household_size": 3,
    "monthly_income": 2400,
    "income_per_person": 800,
    "income_proof": [
      { "fileId": "fil_01JFA8…", "name": "paystub-nov.pdf", "size": 48211, "mimeType": "application/pdf" }
    ],
    "consent": true
  },
  "participants": [
    { "id": "prt_01JFA8…", "role": "respondent", "userId": null, "email": "ada@example.com", "fieldScope": null }
  ],
  "meta": {
    "startedAt": "2026-12-11T15:02:11Z",
    "submittedAt": "2026-12-11T15:09:40Z",
    "lastSavedAt": "2026-12-11T15:09:40Z",
    "lastPageId": "review",
    "prefilledFields": ["email"],
    "overLimit": false
  }
}
```

Grace has no `dep_school` key because that field was hidden for her row.

### 4.3 How it exports to CSV

The JSON export is the response as above. The CSV export has one row per
response, and a repeating group becomes numbered column groups up to the
largest row count in the export:

```
response_id, submitted_at, status, outcome, outcome_reason, closed_at, assignee, first_name, …, dependents_count,
dependents_1_dep_name, dependents_1_dep_relationship, …, dependents_2_dep_name, …
```

Headers use field IDs by default, with a "use labels" option. Files export as
their names plus a signed download link (or a zip of files on request). The
exporter also offers a **"one row per dependent"** export for a group, which is
often easier to analyse. This choice is made at export time and doesn't affect
storage.

---

## 5. Records and versioning (storage outline)

**[DECIDE-2]** The database engine decides the details. The shape is:

| Collection/table | Holds |
|---|---|
| `docket_forms` | `id`, `workspaceId`, `slug`, `draft` (definition), `draftUpdatedAt`, `publishedVersion` (int or null), `closed`, `createdBy`, timestamps |
| `docket_form_versions` | `formId`, `version`, `definition` (immutable snapshot), `publishedBy`, `publishedAt`. Unique on (`formId`, `version`) |
| `docket_responses` | §3 |
| `docket_response_revisions` | `responseId`, `revision`, `data`, `editedBy`, `editedAt` |
| `docket_response_activity` | append-only log |
| `docket_response_notes` | internal notes |
| `docket_resume_tokens` | `tokenHash`, `responseId`, `expiresAt` |
| `docket_files` | upload metadata, storage key, `responseId` (null until submit, then GC'd if orphaned) |
| `docket_blocks` | phase 2 reusable sections (a `Section` JSON with its fields) |
| `docket_webhooks` | phase 2 |

Forms belong to a **workspace**. `createdBy` is history only and grants no
ownership.

**Publishing rules** (this is what "Don't let editing a published form silently
change its data structure" turns into):

1. Editing always changes `draft`. Published versions are never edited.
2. **Publish** validates the draft, computes a structural diff against the
   latest version (fields added, removed, moved in or out of a group, type
   changed, options removed), shows it, and creates version N+1 only after you
   confirm.
3. **Blocked outright:** reusing an existing field ID with a different `type`,
   or moving a field into or out of a repeating group. The builder offers
   "replace with a new field" instead. That's the only way the same key could
   mean two different shapes in your data.
4. Removing a field or an option is allowed. Old responses keep their data and
   still render against their own `formVersion`. Exports are a union across
   versions.
5. Partial responses in progress when you publish continue on their original
   version, so a respondent's half-filled form never changes under them.

How it's built (`diffForPublish` in `src/schema/diff.ts`, `publish` in
`src/server/forms.ts`):

- The type and group checks run against **every** published version, not just
  the latest, so a field removed in v2 can't come back in v3 as a different type
  under the same ID.
- Two type changes keep the stored shape and are allowed with a note:
  short text ↔ long text, and single choice ↔ dropdown.
- Changes are listed as **Can't publish** (blocked), **Check before publishing**
  (removed fields, options, stages or decisions) and **Also changing** (added
  fields and options, newly required fields, new labels). Content blocks and
  wording that doesn't change data aren't listed.
- Publishing goes ahead only if the draft and the latest version are exactly
  the ones that were reviewed. If anyone saved or published in between, you're
  asked to review again.
- A form needs at least one question to be published. Drafts can be saved with
  problems; publishing can't.
- Drafts are saved with a "last changed" check, so two people editing at once
  can't silently overwrite each other.

---

## 6. Decisions I need from you

These are hard to reverse once data exists.

| # | Decision | My recommendation |
|---|---|---|
| **DECIDE-1** | **Field ID style.** (a) Readable slugs like `first_name`, editable until first publish, then frozen. (b) Opaque generated IDs (`f_7Hk2`) plus a separate editable "name" used in expressions. | **(a)**. Expressions, JSON exports and git diffs stay readable, and the freeze-on-publish rule gives the stability you asked for. (b) is safer against "I want to rename it" requests but makes raw data and expressions unreadable without tooling. |
| **DECIDE-2** | **Database.** The `docket_` "collection" prefix suggests MongoDB. Is the platform on Mongo, or Postgres with JSONB (or something else)? Which ORM/driver? | Whatever the platform uses. Both suit this schema. On Postgres I'd use JSONB for `definition`/`data` with ordinary columns for `status`, `outcome`, `closedAt`, `assigneeId`, `formId`, `formVersion`, `submittedAt`, so the docket view filters on indexed columns. |
| **DECIDE-3** | **Expression syntax**: word operators `and`/`or`/`not` with `==` (as in your example), rather than `&&`/`||`. | Words only, as above. One way to write things, and friendlier for non-developers. |
| **DECIDE-4** | **Hidden field values**: drop them on submit (data reflects only what the respondent saw), or keep them? | **Drop.** Otherwise answers from a branch the respondent backed out of end up in exports. During filling they're kept client-side, so toggling a choice back doesn't wipe what they typed. |
| **DECIDE-5** | **Phone storage**: as typed only, or also a normalised E.164 copy (adds `libphonenumber-js` min metadata, about 80 KB, loaded on the server only) | Store what was typed, add E.164 on the server only. No client cost. |
| **DECIDE-6** | **Unanswered = absent key** (not `null`) in `data`. | Absent. Smaller records and an unambiguous "never answered". |
| **DECIDE-7** | **Calculated values stored** on the response (server-recomputed) rather than computed at read time. | Store. Exports and the docket view stay fast and reflect the logic as it was at submit time. |

---

## 7. What I need for step 2 (folder structure and platform integration)

This repository is currently empty, so I can't see the platform's existing
code. To plug Docket into the shared auth, billing and UI rather than invent
my own, I need to know:

- Where the platform lives: is this repo meant to become a package inside the
  platform monorepo, or should I add that repo to the session?
- The names of the shared packages (e.g. `@platform/auth`, `@platform/ui`,
  `@platform/billing`) and how modules register routes, navigation and plan
  entitlements.
- Next.js version and router (App Router assumed), package manager, and test
  runner (I'd default to Vitest for the schema and logic packages).

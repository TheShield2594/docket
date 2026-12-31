import type { EditRefusal } from "@platform/docket/server";

/** Why a respondent can't change their answers, in words for them. */
export const EDIT_REFUSED: Record<EditRefusal, string> = {
  gone: "This link has run out, or isn't one of ours. If you need to change something, get in touch with whoever runs this form.",
  form_closed: "This form is closed, so answers can't be changed any more. Get in touch with whoever runs it if something is wrong.",
  closed: "Your response has been dealt with and closed, so it can't be changed any more.",
  decided: "A decision has been made about your response, so it can't be changed any more.",
  stage: "Someone has started dealing with your response, so it can't be changed any more. Get in touch with them if something is wrong.",
  redacted: "Some of your answers have been deleted for privacy, so the response can't be changed any more.",
};

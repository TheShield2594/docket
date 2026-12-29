"use client";

import { useState } from "react";
import type { MailLabel, MailRuleView } from "@platform/team/server";
import { SNOOZES } from "@platform/team/snooze";
import { ActionForm } from "@/components/forms";
import { saveRule } from "../actions";

interface Box {
  id: string;
  name: string;
  shared: boolean;
}

interface RuleProps {
  rule?: MailRuleView;
  boxes: Box[];
  labels: MailLabel[];
  members: { id: string; name: string }[];
}

/** Which mail a rule is for and what to do with it. What can be chosen depends on whose mailbox it's for. */
export function RuleForm(props: RuleProps) {
  // Starts afresh for the next rule only once one was added. If it couldn't be, everything chosen stays.
  const [made, setMade] = useState(0);
  return <Fields key={made} {...props} onDone={() => !props.rule && setMade((n) => n + 1)} />;
}
function Fields({ rule, boxes, labels, members, onDone }: RuleProps & { onDone: () => void }) {
  const hasOwn = boxes.some((b) => !b.shared);
  const [box, setBox] = useState(rule ? (rule.mailboxId ?? "") : hasOwn ? "" : (boxes[0]?.id ?? ""));
  const shared = boxes.find((b) => b.id === box)?.shared ?? false;
  const usable = labels.filter((l) => l.shared === shared);
  const options = usable.map((l) => (
    <option key={l.id} value={l.id}>
      {l.name}
    </option>
  ));
  return (
    <ActionForm action={saveRule.bind(null, rule?.id ?? null)} onDone={onDone} className="fields">
      <label>
        In
        <select name="box" value={box} onChange={(e) => setBox(e.target.value)}>
          {/* A rule for all of them outlives the last one. */}
          {(hasOwn || rule?.mailboxId === null) && <option value="">All my own mailboxes</option>}
          {boxes.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
              {b.shared ? " (shared)" : ""}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="mail-rule">
        <legend>When mail arrives</legend>
        <label>
          From
          <input name="from" maxLength={200} defaultValue={rule?.from} placeholder="ada@example.org, @example.org or a name" autoComplete="off" />
        </label>
        <label>
          Subject has
          <input name="subject" maxLength={200} defaultValue={rule?.subject} autoComplete="off" />
        </label>
        {usable.length > 0 && (
          <label>
            Has the label
            <select name="label" defaultValue={rule?.labelId ?? ""} key={`when ${shared}`}>
              <option value="">Any or none</option>
              {options}
            </select>
          </label>
        )}
      </fieldset>
      <fieldset className="mail-rule">
        <legend>Do this</legend>
        <label>
          Put it
          <select name="put" defaultValue={rule?.block ? "block" : rule?.snooze ? `snooze:${rule.snooze}` : rule?.archive ? "archive" : ""}>
            <option value="">In the inbox</option>
            <option value="archive">In the archive</option>
            {SNOOZES.map((s) => (
              <option key={s.id} value={`snooze:${s.id}`}>
                Snooze: {s.label.toLowerCase()}
              </option>
            ))}
            <option value="block">In the trash (block the sender)</option>
          </select>
        </label>
        {usable.length > 0 && (
          <label>
            Add the label
            <select name="addLabel" defaultValue={rule?.addLabelId ?? ""} key={`then ${shared}`}>
              <option value="">None</option>
              {options}
            </select>
          </label>
        )}
        {shared && (
          <label>
            Give it to
            <select name="assignee" defaultValue={rule?.assigneeId ?? ""}>
              <option value="">Nobody</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="check">
          <input type="checkbox" name="read" defaultChecked={rule?.read} /> Mark it read
        </label>
      </fieldset>
      <button>{rule ? "Save rule" : "Add rule"}</button>
    </ActionForm>
  );
}

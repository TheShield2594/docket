"use client";

import { useEffect, useState } from "react";
import { setShortcutsEnabled } from "@/lib/shortcuts";

/** Kept in this browser, like the same switch in the list of shortcuts. */
export function Shortcuts() {
  const [on, setOn] = useState(true);
  useEffect(() => setOn(localStorage.getItem("shortcuts") !== "off"), []);
  return (
    <label className="check">
      <input
        type="checkbox"
        checked={on}
        onChange={(e) => {
          setOn(e.target.checked);
          setShortcutsEnabled(e.target.checked);
          localStorage.setItem("shortcuts", e.target.checked ? "on" : "off");
          window.dispatchEvent(new Event("shortcuts-changed"));
        }}
      />
      Single-key shortcuts, in this browser
    </label>
  );
}

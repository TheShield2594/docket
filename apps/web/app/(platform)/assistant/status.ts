import type { RunView } from "@platform/team/server";

export const STATUS: Record<RunView["status"], string> = { waiting: "Working on it", running: "Working on it", done: "Answered", failed: "Not answered", stopped: "Stopped" };

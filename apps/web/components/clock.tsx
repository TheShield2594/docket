"use client";

import type { Clock } from "@platform/auth";
import { createContext, useContext, type ReactNode } from "react";

const Chosen = createContext<Clock>("12");

/** Tells browser components how this person wants times written. The server has `hourClock`. */
export const ClockProvider = ({ clock, children }: { clock: Clock; children: ReactNode }) => <Chosen value={clock}>{children}</Chosen>;
export const useClock = (): Clock => useContext(Chosen);

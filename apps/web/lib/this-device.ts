import type { Device } from "./install";

/** What this browser says about itself. Only in the browser. */
export const thisDeviceIs = (): Device => ({
  userAgent: navigator.userAgent,
  touchPoints: navigator.maxTouchPoints,
  standalone: window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true,
});

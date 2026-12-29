/** Whether this browser has to be put on the Home Screen before it can show notifications. No DOM imports. */

export interface Device {
  userAgent: string;
  touchPoints: number;
  /** Opened from the Home Screen. */
  standalone: boolean;
}

/** iPads say they're Macs, but no Mac has a touch screen. */
export const isApplePhone = ({ userAgent, touchPoints }: Pick<Device, "userAgent" | "touchPoints">): boolean => /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1);

export const needsInstall = (d: Device): boolean => isApplePhone(d) && !d.standalone;

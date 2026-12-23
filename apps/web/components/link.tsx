import NextLink from "next/link";
import type { ComponentProps } from "react";

/**
 * A link that isn't fetched ahead of time. These pages refresh as people work,
 * and each refresh would otherwise fetch every page linked from the screen again.
 */
export default function Link(props: ComponentProps<typeof NextLink>) {
  return <NextLink prefetch={false} {...props} />;
}

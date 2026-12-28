import { team } from "@/lib/platform";
import { versionRoute } from "@/lib/version-route";

export const GET = versionRoute(() => team().pages);

import { docRoutes } from "@/lib/doc-routes";
import { team } from "@/lib/platform";

export const { GET, POST } = docRoutes(() => team().canvases);

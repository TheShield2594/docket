import { docRoutes } from "@/lib/doc-routes";
import { team } from "@/lib/platform";

/** What's written in a row of a database. */
export const { GET, POST } = docRoutes(() => team().databases.body);

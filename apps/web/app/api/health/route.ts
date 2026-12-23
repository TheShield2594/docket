import { sql } from "drizzle-orm";
import { db } from "@/lib/platform";

export const dynamic = "force-dynamic";

/** Whether this server is up and reaches its database, for whatever watches over it. */
export async function GET() {
  try {
    await db().execute(sql`select 1`);
    return new Response("ok");
  } catch {
    return new Response("The database can't be reached.", { status: 503 });
  }
}

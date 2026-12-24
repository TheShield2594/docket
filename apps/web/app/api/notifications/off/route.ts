import { mailOffRoute } from "@/lib/mail-off";
import { team } from "@/lib/platform";

export const { GET, POST } = mailOffRoute({
  describe: async (t) => (team().notices.isOffLink(t) ? "daily emails about what's waiting in your inbox" : null),
  turnOff: (t) => team().notices.turnOff(t),
  again: "in your inbox, under Notifications",
});

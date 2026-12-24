import { mailOffRoute } from "@/lib/mail-off";
import { docketMail } from "@/lib/platform";

export const { GET, POST } = mailOffRoute({ describe: async (t) => docketMail()?.describeOff(t), turnOff: async (t) => docketMail()?.turnOff(t), again: "in Docket" });

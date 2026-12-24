/** Makes the keys for notifications in browsers: see docs/notifications.md. */
import { newPushKeys } from "@platform/team/server";

const { publicKey, privateKey } = await newPushKeys();
console.log(`PUSH_PUBLIC_KEY=${publicKey}\nPUSH_PRIVATE_KEY=${privateKey}`);

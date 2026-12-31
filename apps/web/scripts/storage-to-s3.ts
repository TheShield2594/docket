/**
 * Copies every uploaded file from the folder STORAGE_DIR to the bucket S3_BUCKET names. Safe to stop
 * and run again. Deletes nothing: the folder can go once all is well. See docs/storage.md.
 *   pnpm --filter web storage:to-s3
 */
import { copyFolder, storageFromEnv } from "@platform/storage";

if (!process.env.S3_BUCKET) {
  console.error("S3_BUCKET isn't set, so there's nowhere to copy to. See docs/storage.md.");
  process.exit(1);
}
const { copied, there } = await copyFolder(process.env, storageFromEnv(process.env), (done, of) => {
  if (done % 100 === 0) console.log(`${done} of ${of}`);
});
console.log(`Copied ${copied} ${copied === 1 ? "file" : "files"}. ${there} ${there === 1 ? "was" : "were"} there already.`);

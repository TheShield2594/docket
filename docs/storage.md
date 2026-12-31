# Where uploaded files are kept

Files sent with forms, and those in Files, mail and chat, are kept in a folder (`STORAGE_DIR`), or in a
bucket on any server that speaks S3, such as MinIO or Garage.

Either way the app hands files out itself, once it has checked who's asking. The bucket should be private: browsers
never go to it. Files are named by random IDs, never by a person, a form or a file's own name.

## Using a bucket

Make a bucket, and a key that can read, write and delete in it. Then set these, for the web app and the worker:

```
S3_BUCKET=docket
S3_ENDPOINT=https://minio.example.org
S3_ACCESS_KEY_ID=…
S3_SECRET_ACCESS_KEY=…
```

`S3_REGION` is `us-east-1` unless you set it; Garage's is usually `garage`. `S3_ENCRYPTION=AES256` or `aws:kms`
asks the server to encrypt each file it keeps. MinIO refuses files then, unless it has been given keys to do it with.

## Moving from the folder

1. Set the above, but don't restart yet.
2. Copy the files. This can be stopped and run again, reads each one back to check it, and deletes nothing:

   ```bash
   pnpm --filter web storage:to-s3
   ```

   With Docker:

   ```bash
   docker compose run --rm web storage-to-s3
   ```

3. Stop the web app and the worker, and run it once more for what was added meanwhile. Then start them.
4. Once all is well, the folder can go.

With Docker, `people.json` stays in the same volume, so keep that and delete only `files` in it.

## How much is used

Each workspace's usage is in the database, in `billing_usage`: `docket.responses` by the month, and
`docket.storage_bytes` and `files.storage_bytes` for what's kept now. The first is files sent with forms, and
doesn't count forms' logos. The worker counts both again every hour, from what's really there.

`PLAN_LIMITS=docket.responses=1000,docket.storage_bytes=5000000000` sets how much each workspace should use.
Going over never stops or refuses anything. Responses are still taken, and marked in the inbox, and admins are
sent an email, at most once a day.

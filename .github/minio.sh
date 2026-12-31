#!/bin/sh
# Starts MinIO for the tests of files kept in a bucket. Built from source, through Go's module
# proxy, as its makers no longer offer it ready-built.
set -eu
GOBIN="$RUNNER_TEMP" go install github.com/minio/minio@v0.0.0-20260212201848-7aac2a2c5b7c
MINIO_ROOT_USER=docket MINIO_ROOT_PASSWORD=docket-test-only nohup "$RUNNER_TEMP/minio" server "$RUNNER_TEMP/buckets" --address 127.0.0.1:9000 > "$RUNNER_TEMP/minio.log" 2>&1 &
curl -fsS --retry 30 --retry-delay 1 --retry-all-errors http://127.0.0.1:9000/minio/health/live || { cat "$RUNNER_TEMP/minio.log"; exit 1; }
{
  echo TEST_S3_ENDPOINT=http://127.0.0.1:9000
  echo TEST_S3_ACCESS_KEY_ID=docket
  echo TEST_S3_SECRET_ACCESS_KEY=docket-test-only
} >> "$GITHUB_ENV"

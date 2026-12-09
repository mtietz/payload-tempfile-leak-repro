# Payload: temp files leak after successful uploads with `useTempFiles` + `@payloadcms/storage-s3`

Minimal reproduction for a bug in `@payloadcms/plugin-cloud-storage` (verified on **3.95.0**).

With `upload.useTempFiles: true` and a cloud storage adapter, every **successful** upload leaves
its temp file in `tempFileDir`. Uploads that fail before reaching storage are cleaned up correctly.

## Run

No credentials and no external services are needed: the script uses Payload's own REST handler
(`handleEndpoints`, which the Next.js route also calls), SQLite, and a local S3 emulator (`s3rver`).

```sh
npm install
npm run repro
```

or with Docker (Node 22):

```sh
docker run --rm -v "$PWD":/repro -w /repro node:22-bookworm-slim sh -c "npm install && npm run repro"
```

## Output

```
failed upload       → HTTP 400, temp files: []
successful upload   → HTTP 201, object in S3: 31000 bytes, temp files: ["tmp-2-1796813069293"]

BUG: 1 temp file(s) left in /tmp/payload-tempfile-repro-…/upload-tmp after a successful upload.
```

The script exits with code `1` while the bug is present and `0` once it is fixed. The failing
upload (a corrupt PNG) is only there for contrast: it errors before the storage hook runs.

## Cause

1. `@payloadcms/storage-s3` `handleUpload` returns `data` (the whole document).
2. `@payloadcms/plugin-cloud-storage` `afterChange` treats that object as metadata, which is
   never empty, so it sets `req.file = undefined` and persists the metadata with an extra
   `payload.update()`.
3. `create` then calls `unlinkTempFiles({ req })`, which only deletes `req.file?.tempFilePath`.
   That path is already gone, so nothing is deleted.

Uploads that fail before the `afterChange` hook runs still have `req.file` set, so their temp
file is removed.

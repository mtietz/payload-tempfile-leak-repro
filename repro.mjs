/**
 * Minimal reproduction: with `upload.useTempFiles` and `@payloadcms/storage-s3`, every
 * SUCCESSFUL upload leaves its temp file in `tempFileDir`; uploads that fail before reaching
 * storage are cleaned up.
 *
 * No Next.js, no credentials, no external services: Payload's own REST handler
 * (`handleEndpoints`, what the Next.js route calls), SQLite, and a local S3 emulator (s3rver).
 *
 *   npm install && npm run repro
 */
import { mkdtemp, readdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { HeadObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { s3Storage } from '@payloadcms/storage-s3'
import { buildConfig, getPayload, handleEndpoints } from 'payload'
import S3rver from 's3rver'

const workDir = await mkdtemp(path.join(os.tmpdir(), 'payload-tempfile-repro-'))
const tempFileDir = path.join(workDir, 'upload-tmp')
const bucket = 'repro-bucket'
const credentials = { accessKeyId: 'S3RVER', secretAccessKey: 'S3RVER' }

// --- local S3 emulator ------------------------------------------------------------------------
const s3rver = new S3rver({
  address: '127.0.0.1',
  port: 0,
  silent: true,
  directory: path.join(workDir, 's3'),
  configureBuckets: [{ name: bucket }],
})
const { port } = await s3rver.run()
const s3Config = {
  endpoint: `http://127.0.0.1:${port}`,
  region: 'us-east-1',
  forcePathStyle: true,
  credentials,
  requestChecksumCalculation: 'WHEN_REQUIRED',
  responseChecksumValidation: 'WHEN_REQUIRED',
}

// --- Payload ------------------------------------------------------------------------------------
const config = buildConfig({
  secret: 'repro-secret-repro-secret-repro-secret',
  db: sqliteAdapter({ client: { url: `file:${path.join(workDir, 'db.sqlite')}` }, push: true }),
  upload: { useTempFiles: true, tempFileDir },
  collections: [
    {
      slug: 'media',
      access: { create: () => true, read: () => true },
      upload: { mimeTypes: ['application/pdf', 'text/plain'] },
      fields: [],
    },
  ],
  plugins: [s3Storage({ bucket, collections: { media: true }, config: s3Config })],
  telemetry: false,
  // Keep the output readable: the intentionally failing upload would log a stack trace.
  logger: { options: { level: 'silent' } },
})
const payload = await getPayload({ config })

async function restUpload(name, body, type) {
  const form = new FormData()
  form.append('file', new Blob([body], { type }), name)
  form.append('_payload', JSON.stringify({}))
  const request = new Request('http://localhost:3000/api/media', { method: 'POST', body: form })
  return handleEndpoints({ config, request, path: '/api/media' })
}

const tempFiles = async () => readdir(tempFileDir).catch(() => [])

// --- 1) upload that fails before storage (corrupt PNG): temp file IS removed -----------------
const rejected = await restUpload('image.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'image/png')
console.log(`failed upload       → HTTP ${rejected.status}, temp files: ${JSON.stringify(await tempFiles())}`)

// --- 2) successful upload: temp file is NOT removed -------------------------------------------
const content = 'hello from the temp file repro\n'.repeat(1000)
const ok = await restUpload('hello.txt', content, 'text/plain')
const { doc } = await ok.json()
const head = await new S3Client(s3Config).send(new HeadObjectCommand({ Bucket: bucket, Key: doc.filename }))
const leaked = await tempFiles()
console.log(`successful upload   → HTTP ${ok.status}, object in S3: ${head.ContentLength} bytes, temp files: ${JSON.stringify(leaked)}`)

await payload.destroy?.()
await s3rver.close()

if (leaked.length > 0) {
  console.log(`\nBUG: ${leaked.length} temp file(s) left in ${tempFileDir} after a successful upload.`)
  process.exit(1)
}
console.log('\nOK: no temp files left behind.')
process.exit(0)

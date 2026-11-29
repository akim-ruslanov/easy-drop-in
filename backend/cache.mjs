import { createJsonStore } from './storage.mjs';

// Persistent cache for the merged events feed. In Lambda this is a single
// S3 object; self-hosted / locally it is a JSON file under DATA_DIR (default
// backend/.cache). Keeping one small object means a cold start costs at most
// one S3 GET and a rebuild at most one PUT.
const BUCKET = process.env.CACHE_BUCKET || '';
const KEY = process.env.CACHE_KEY || 'feed.json';
const feedStore = createJsonStore('feed.json', () => null, { pretty: false });

let s3ClientPromise = null;

async function getS3Client() {
  if (!s3ClientPromise) {
    s3ClientPromise = import('@aws-sdk/client-s3').then(({ S3Client }) => new S3Client({}));
  }
  return s3ClientPromise;
}

export async function readFeedCache() {
  if (!BUCKET) return feedStore.read();
  try {
    const { GetObjectCommand } = await import('@aws-sdk/client-s3');
    const client = await getS3Client();
    const res = await client.send(new GetObjectCommand({ Bucket: BUCKET, Key: KEY }));
    const text = res.Body.transformToString
      ? await res.Body.transformToString()
      : await new Response(res.Body).text();
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function writeFeedCache(data) {
  if (!BUCKET) {
    await feedStore.write(data);
    return;
  }
  const { PutObjectCommand } = await import('@aws-sdk/client-s3');
  const client = await getS3Client();
  await client.send(
    new PutObjectCommand({
      Bucket: BUCKET,
      Key: KEY,
      Body: JSON.stringify(data),
      ContentType: 'application/json',
    }),
  );
}

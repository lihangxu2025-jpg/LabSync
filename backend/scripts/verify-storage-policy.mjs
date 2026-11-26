import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import { GetBucketVersioningCommand, HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";

config({ path: fileURLToPath(new URL("../.env", import.meta.url)) });

const { S3_REGION: region, S3_ENDPOINT: endpoint, S3_BUCKET: bucket,
  S3_ACCESS_KEY_ID: accessKeyId, S3_SECRET_ACCESS_KEY: secretAccessKey } = process.env;
if (!region || !bucket || !accessKeyId || !secretAccessKey) {
  throw new Error("S3_REGION, S3_BUCKET, and S3 credentials must be configured.");
}
const client = new S3Client({
  region,
  ...(endpoint ? { endpoint, forcePathStyle: true } : {}),
  credentials: { accessKeyId, secretAccessKey },
});
const key = `projects/__labsync_probe__/resources/${randomUUID()}`;
try {
  const versioning = await client.send(new GetBucketVersioningCommand({ Bucket: bucket }));
  if (versioning.Status !== undefined) {
    throw new Error(`Bucket versioning is ${versioning.Status}; LabSync requires a bucket that has never enabled versioning.`);
  }
  console.log("Verified: S3 bucket versioning is not enabled.");
  try {
    await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    throw new Error("Unexpected existing object at the randomly generated probe key.");
  } catch (error) {
    if (error?.$metadata?.httpStatusCode !== 404) {
      throw new Error(`Missing-object HEAD returned ${error?.$metadata?.httpStatusCode ?? "unknown"}; expected 404. Check s3:ListBucket and object access permissions.`, { cause: error });
    }
  }
  console.log("Verified: missing destination HEAD returns 404 under the configured S3 application identity.");
} finally {
  client.destroy();
}

import {
  HeadObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const URL_EXPIRES_IN = 300;

type StorageConfig = {
  client: S3Client;
  bucket: string;
};

let cachedConfig: StorageConfig | undefined;

function getStorageConfig(): StorageConfig {
  if (cachedConfig) return cachedConfig;

  const region = process.env.S3_REGION;
  const endpoint = process.env.S3_ENDPOINT;
  const bucket = process.env.S3_BUCKET;
  const accessKeyId = process.env.S3_ACCESS_KEY_ID;
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY;

  if (!region || !bucket || !accessKeyId || !secretAccessKey) {
    throw new Error("Cloud storage is not configured.");
  }

  const client = new S3Client({
    region,
    ...(endpoint ? { endpoint } : {}),
    credentials: { accessKeyId, secretAccessKey },
  });

  cachedConfig = { client, bucket };
  return cachedConfig;
}

export async function createUploadUrl(
  objectKey: string,
  mimeType: string,
): Promise<string> {
  const { client, bucket } = getStorageConfig();

  return getSignedUrl(
    client,
    new PutObjectCommand({
      Bucket: bucket,
      Key: objectKey,
      ContentType: mimeType,
    }),
    { expiresIn: URL_EXPIRES_IN },
  );
}

export async function createDownloadUrl(objectKey: string): Promise<string> {
  const { client, bucket } = getStorageConfig();

  return getSignedUrl(
    client,
    new GetObjectCommand({
      Bucket: bucket,
      Key: objectKey,
    }),
    { expiresIn: URL_EXPIRES_IN },
  );
}

export async function getStoredFileSize(
  objectKey: string,
): Promise<bigint | null> {
  const { client, bucket } = getStorageConfig();

  const result = await client.send(
    new HeadObjectCommand({
      Bucket: bucket,
      Key: objectKey,
    }),
  );

  return result.ContentLength === undefined
    ? null
    : BigInt(result.ContentLength);
}

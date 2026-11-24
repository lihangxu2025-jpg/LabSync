import {
  HeadObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  DeleteObjectCommand,
  CopyObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const URL_EXPIRES_IN = 300;

type StorageConfig = {
  client: S3Client;
  bucket: string;
};

let cachedConfig: StorageConfig | undefined;
let cachedSettings: string[] | undefined;

function getStorageConfig(): StorageConfig {

  const region = process.env.S3_REGION;
  const endpoint = process.env.S3_ENDPOINT;
  const bucket = process.env.S3_BUCKET;
  const accessKeyId = process.env.S3_ACCESS_KEY_ID;
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY;

  if (!region || !bucket || !accessKeyId || !secretAccessKey) {
    throw new Error("Cloud storage is not configured.");
  }

  const settings = [region, endpoint ?? "", bucket, accessKeyId, secretAccessKey];

  if (cachedConfig && cachedSettings?.every(
    (value, index) => value === settings[index],
  )) {
    return cachedConfig;
  }

  const client = new S3Client({
    region,
    ...(endpoint ? { endpoint, forcePathStyle: true } : {}),
    credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: "WHEN_REQUIRED",
  });

  cachedConfig = { client, bucket };
  cachedSettings = settings;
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

/**
 * Remove a resource object from S3-compatible storage.
 */
export async function deleteStoredFile(objectKey: string): Promise<void> {
  const { client, bucket } = getStorageConfig();

  await client.send(
    new DeleteObjectCommand({
      Bucket: bucket,
      Key: objectKey,
    }),
  );
}

/**
 * Copy a temporary upload to its permanent storage key.
 */
export async function copyStoredFile(
  sourceKey: string,
  destinationKey: string,
): Promise<bigint> {
  const { client, bucket } = getStorageConfig();

  try {
    await client.send(
      new HeadObjectCommand({ Bucket: bucket, Key: destinationKey }),
    );
    throw new Error("Published file already exists.");
  } catch (error) {
    if (
      !(error instanceof Error) ||
      (error.name !== "NotFound" &&
        error.name !== "NoSuchKey" &&
        error.name !== "NotFoundException")
    ) {
      throw error;
    }
  }

  const source = await client.send(
    new HeadObjectCommand({ Bucket: bucket, Key: sourceKey }),
  );

  if (!source.ETag || source.ContentLength === undefined) {
    throw new Error("Uploaded file metadata is unavailable.");
  }

  await client.send(
    new CopyObjectCommand({
      Bucket: bucket,
      CopySource: `${bucket}/${sourceKey.split("/").map(encodeURIComponent).join("/")}`,
      CopySourceIfMatch: source.ETag,
      Key: destinationKey,
    }),
  );

  return BigInt(source.ContentLength);
}

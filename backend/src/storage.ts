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

/** Fail fast before changing a resource's persistent deletion state. */
export function assertStorageConfigured(): void {
  getStorageConfig();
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

function downloadContentDisposition(title: string): string {
  // Keep path separators and ASCII control characters out of the suggested filename.
  const sanitizedTitle = title.replace(/[\x00-\x1f\x7f/\\]/g, "_").trim();
  const filename = !sanitizedTitle || sanitizedTitle === "." || sanitizedTitle === ".." ? "download" : sanitizedTitle;
  // filename is the quoted ASCII fallback. filename* carries the UTF-8 name without raw Unicode in the header.
  const fallback = filename.replace(/[^\x20-\x7e]|["%]/g, "_");
  // Encode the characters that encodeURIComponent leaves untouched but filename* does not allow.
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

export async function createDownloadUrl(objectKey: string, title: string): Promise<string> {
  const { client, bucket } = getStorageConfig();

  return getSignedUrl(
    client,
    new GetObjectCommand({
      Bucket: bucket,
      Key: objectKey,
      // S3 applies the response header on the browser's direct download, so the override is part of the signed GET.
      ResponseContentDisposition: downloadContentDisposition(title),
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

/** Remove both the staged upload and the published resource. */
export async function deleteResourceObjects(objectKey: string): Promise<void> {
  const { client, bucket } = getStorageConfig();

  await client.send(
    new DeleteObjectCommand({ Bucket: bucket, Key: `staging/${objectKey}` }),
  );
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
/**
 * Publish a staged upload. The destination has its own key, never signed for writes.
 * A previous successful copy can be reused after a database transaction rollback.
 *
 * The S3 role needs s3:ListBucket on the bucket so HEAD of a missing destination
 * returns 404 rather than an ambiguous 403. Genuine 403 errors are not ignored.
 */
export async function copyStoredFile(
  sourceKey: string,
  destinationKey: string,
): Promise<bigint> {
  const { client, bucket } = getStorageConfig();
  const resourceId = destinationKey.split("/").at(-1);

  try {
    const published = await client.send(
      new HeadObjectCommand({ Bucket: bucket, Key: destinationKey }),
    );
    if (
      published.Metadata?.["labsync-resource-id"] === resourceId &&
      published.ContentLength !== undefined
    ) {
      // Only the backend can write published keys. Preserve the exact published bytes on retry.
      return BigInt(published.ContentLength);
    }
    throw new Error("Published file already exists without matching ownership metadata.");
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
  if (!source.ETag || source.ContentLength === undefined || !resourceId ||
      !source.ContentType) {
    throw new Error("Uploaded file metadata is unavailable.");
  }

  await client.send(
    new CopyObjectCommand({
      Bucket: bucket,
      CopySource: `${bucket}/${sourceKey.split("/").map(encodeURIComponent).join("/")}`,
      CopySourceIfMatch: source.ETag,
      Key: destinationKey,
      MetadataDirective: "REPLACE",
      ContentType: source.ContentType,
      Metadata: { "labsync-resource-id": resourceId },
    }),
  );

  return BigInt(source.ContentLength);
}

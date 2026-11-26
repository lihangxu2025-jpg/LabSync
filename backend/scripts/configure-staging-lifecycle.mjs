import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import {
  S3Client,
  GetBucketLifecycleConfigurationCommand,
  PutBucketLifecycleConfigurationCommand,
  GetBucketVersioningCommand,
} from "@aws-sdk/client-s3";

config({ path: fileURLToPath(new URL("../.env", import.meta.url)) });

if (!process.argv.includes("--apply")) {
  console.error("No changes made. Run with --apply to configure the selected bucket.");
  process.exitCode = 1;
} else {
  const {
    S3_REGION: region, S3_ENDPOINT: endpoint, S3_BUCKET: bucket,
    S3_ACCESS_KEY_ID: accessKeyId, S3_SECRET_ACCESS_KEY: secretAccessKey,
  } = process.env;
  if (!region || !bucket || !accessKeyId || !secretAccessKey) {
    throw new Error("S3_REGION, S3_BUCKET, and S3 credentials are required.");
  }

  const client = new S3Client({
    region,
    ...(endpoint ? { endpoint, forcePathStyle: true } : {}),
    credentials: { accessKeyId, secretAccessKey },
  });
  const id = "labsync-expire-staging";
  try {
    const versioning = await client.send(new GetBucketVersioningCommand({ Bucket: bucket }));
    if (versioning.Status !== undefined) {
      throw new Error(`Bucket versioning is ${versioning.Status}; use a new bucket where versioning has never been enabled. Suspended versioning still retains old object versions.`);
    }

    let existing = [];
    try {
      const current = await client.send(new GetBucketLifecycleConfigurationCommand({ Bucket: bucket }));
      existing = current.Rules ?? [];
    } catch (error) {
      if (error?.name !== "NoSuchLifecycleConfiguration") throw error;
    }

    const stagingRule = {
      ID: id,
      Status: "Enabled",
      Filter: { Prefix: "staging/" },
      Expiration: { Days: 1 },
    };
    const rules = [...existing.filter((rule) => rule.ID !== id), stagingRule];
    await client.send(new PutBucketLifecycleConfigurationCommand({
      Bucket: bucket,
      LifecycleConfiguration: { Rules: rules },
    }));

    const check = await client.send(new GetBucketLifecycleConfigurationCommand({ Bucket: bucket }));
    const applied = check.Rules?.find((rule) => rule.ID === id);
    if (!applied || applied.Status !== "Enabled" || applied.Expiration?.Days !== 1) {
      throw new Error("S3 did not confirm the required staging expiry rule.");
    }
    console.log(`Verified S3 staging expiry rule on bucket ${bucket}: 1 day.`);
  } finally {
    client.destroy();
  }
}

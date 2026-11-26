-- A durable deletion intent keeps resources hidden if S3 or database cleanup fails.
ALTER TYPE "ResourceStatus" ADD VALUE 'DELETING';

import { fileURLToPath } from "node:url";
import { config } from "dotenv";

config({ path: fileURLToPath(new URL("../.env", import.meta.url)) });

if (!process.argv.includes("--apply")) {
  console.error("No changes made. Build the backend and run with --apply to retry DELETING resources.");
  process.exitCode = 1;
} else {
  const { prisma } = await import("../dist/db.js");
  const { deleteStoredFile } = await import("../dist/storage.js");
  let failures = 0;

  try {
    const pending = await prisma.resource.findMany({
      where: { status: "DELETING" },
      select: { id: true, objectKey: true },
      orderBy: { createdAt: "asc" },
    });

    for (const resource of pending) {
      try {
        await deleteStoredFile(`staging/${resource.objectKey}`);
        await deleteStoredFile(resource.objectKey);
        // Deliberately retain the tombstone. In-flight S3 copies may complete
        // after a database timeout and after an earlier cleanup pass.
        console.log(`Swept resource ${resource.id}; tombstone retained`);
      } catch (error) {
        failures++;
        console.error(`Could not clean resource ${resource.id}`, error);
      }
    }

    console.log(`Cleanup complete: ${pending.length - failures} succeeded, ${failures} failed.`);
    if (failures) process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

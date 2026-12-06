import { prisma } from "./db.js";
import { DEMO_PROJECT_SLUG } from "./demo-project.js";

// Create the demo project once, preserving its current values on repeated runs.
try {
  const project = await prisma.project.upsert({
    where: { slug: DEMO_PROJECT_SLUG },
    update: {},
    create: {
      slug: DEMO_PROJECT_SLUG,
      name: "LabSync Demo Project",
      description: "A sample laboratory project for verifying the local setup.",
    },
    // The upgrade test seeds the demo project before the invite code column exists.
    select: { slug: true },
  });

  console.log(`Seed project available at slug ${project.slug}.`);
} finally {
  // Release database connections on both successful and failed seed runs.
  await prisma.$disconnect();
}

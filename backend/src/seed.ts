import { prisma } from "./db.js";
import { DEMO_PROJECT_SLUG } from "./demo-project.js";

// Create the demo project once, preserving its current values on repeated runs.
// 首次运行创建示例项目，重复执行时保留已有记录的当前字段值。
try {
  const project = await prisma.project.upsert({
    where: { slug: DEMO_PROJECT_SLUG },
    update: {},
    create: {
      slug: DEMO_PROJECT_SLUG,
      name: "LabSync Demo Project",
      description: "A sample laboratory project for verifying the local setup.",
    },
  });

  console.log(`Seed project available at slug ${project.slug}.`);
} finally {
  // Release database connections on both successful and failed seed runs.
  // seed 执行成功或失败后，都释放数据库连接。
  await prisma.$disconnect();
}

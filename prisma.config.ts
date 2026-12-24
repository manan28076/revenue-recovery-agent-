import "dotenv/config";
import { defineConfig } from "prisma/config";

// Generate is also used during dependency installation without a database.
// The local migration entrypoint validates DATABASE_URL before connecting.
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: { url: process.env.DATABASE_URL },
});

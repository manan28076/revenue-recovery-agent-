import "dotenv/config";
import { PrismaClient } from "./generated/client";
import { PrismaPg } from "@prisma/adapter-pg";

export function createPrismaClient(databaseUrl = process.env.DATABASE_URL): PrismaClient {
  // Unit tests import the client without a DB. Never fall back to pg's
  // ambient PGHOST/PGDATABASE defaults when an explicit URL is missing.
  const connectionString = databaseUrl || "postgresql://unconfigured:unconfigured@127.0.0.1:1/recovery_unconfigured";
  const url = new URL(connectionString);
  const limit = url.searchParams.get("connection_limit");
  const timeout = url.searchParams.get("pool_timeout");
  const positiveInteger = (value: string | null, fallback: number) =>
    value !== null && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
  const adapter = new PrismaPg({
    connectionString,
    max: process.env.SIMULATION_RUNTIME==="render_demo" ? 4 : positiveInteger(limit, 10),
    connectionTimeoutMillis: positiveInteger(timeout, 10) * 1000,
    idleTimeoutMillis: 300000,
  }, { schema: "public" });
  return new PrismaClient({ adapter });
}

// Avoid creating a new client on every hot reload in development.
const globalForPrisma = global as unknown as { prisma?: PrismaClient };
export const prisma = globalForPrisma.prisma ?? createPrismaClient();
if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;

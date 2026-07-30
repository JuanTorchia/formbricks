import { vi } from "vitest";

process.env.DATABASE_URL =
  process.env.BUGSMASH_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5432/formbricks_bugsmash?schema=public";
process.env.RATE_LIMITING_DISABLED = "1";

vi.mock("server-only", () => ({}));

import { vi } from "vitest";

process.env.DATABASE_URL ??=
  "postgresql://postgres:postgres@localhost:5432/formbricks_atomicity?schema=public";
process.env.RATE_LIMITING_DISABLED = "1";

vi.mock("server-only", () => ({}));

import { vi } from "vitest";

process.env.DATABASE_URL ??=
  "postgresql://postgres:postgres@localhost:5432/formbricks_bugsmash?schema=public";
process.env.RATE_LIMITING_DISABLED = "1";
process.env.ENCRYPTION_KEY = "bugsmash-local-encryption-key";
process.env.CUBEJS_API_SECRET = "bugsmash-local-cube-secret";
process.env.CUBEJS_API_URL = "http://localhost:4000";
process.env.HUB_API_URL = "http://localhost:8080";
process.env.HUB_API_KEY = "bugsmash-local-hub-key";

vi.mock("server-only", () => ({}));

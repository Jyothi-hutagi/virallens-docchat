import os from "node:os";
import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    env: {
      NODE_ENV: "test",
      AI_PROVIDER: "mock",
      DATABASE_URL: "",
      DATA_DIR: path.join(os.tmpdir(), `docchat-test-${process.pid}`),
    },
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});

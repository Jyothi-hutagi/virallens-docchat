import { describe, expect, it } from "vitest";
import { withRateLimitRetry } from "../src/ai/provider.js";

const rateLimited = (message: string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(message), { status: 429, ...extra });

describe("withRateLimitRetry", () => {
  it("waits as long as the provider asks, then succeeds", async () => {
    const waits: number[] = [];
    let calls = 0;
    const result = await withRateLimitRetry(
      async () => {
        if (++calls < 3) throw rateLimited("Embed tokens per minute exceeded. Please retry in 24.3s.");
        return "ok";
      },
      async (ms) => void waits.push(ms),
    );
    expect(result).toBe("ok");
    expect(waits).toEqual([24_800, 24_800]);
  });

  it("does not retry exhausted credit or daily quotas", async () => {
    const noWait = async () => {};
    for (const err of [
      rateLimited("You have no credits remaining.", { code: "credit_balance_exhausted" }),
      rateLimited("Quota exceeded", { error: { details: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }] } }),
    ]) {
      let calls = 0;
      await expect(withRateLimitRetry(async () => (calls++, Promise.reject(err)), noWait)).rejects.toBe(err);
      expect(calls).toBe(1);
    }
  });

  it("does not retry other errors", async () => {
    let calls = 0;
    const err = Object.assign(new Error("bad request"), { status: 400 });
    await expect(withRateLimitRetry(async () => (calls++, Promise.reject(err)), async () => {})).rejects.toBe(err);
    expect(calls).toBe(1);
  });
});

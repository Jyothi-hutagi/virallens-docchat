import { describe, expect, it } from "vitest";
import { numbersIn, verifyAnswer } from "../src/rag/answer.js";
import type { RetrievedChunk } from "../src/rag/retrieve.js";

const src = (content: string): RetrievedChunk => ({
  id: "c",
  documentId: "d",
  versionId: "v",
  version: 1,
  title: "Lease",
  content,
  pageStart: 4,
  pageEnd: 4,
  section: null,
  similarity: 0.5,
  keywordHit: true,
  score: 1,
});

describe("verifyAnswer", () => {
  it("accepts a cited answer whose numbers appear in the source", () => {
    const r = verifyAnswer("The deposit is $12,500 [S1].", [src("Security deposit: $12,500 payable on signing.")]);
    expect(r.status).toBe("answered");
    expect(r.citations).toHaveLength(1);
    expect(r.citations[0]!.pageStart).toBe(4);
  });

  it("flags figures that are not in the cited sources", () => {
    const r = verifyAnswer("The deposit is $15,000 [S1].", [src("Security deposit: $12,500 payable on signing.")]);
    expect(r.status).toBe("unverified");
    expect(r.notes[0]).toContain("15000");
  });

  it("strips citations to sources that were never provided", () => {
    const r = verifyAnswer("Rent is due monthly [S1][S9].", [src("Rent is due monthly.")]);
    expect(r.content).toBe("Rent is due monthly [S1].");
    expect(r.citations.map((c) => c.label)).toEqual([1]);
  });

  it("splits grouped citations and still drops unknown ids", () => {
    const sources = [src("Knows React."), src("Uses Redux."), src("Built dashboards.")];
    const r = verifyAnswer("He knows React [S1, S2; S9]. He built dashboards [S2-S3].", sources);
    expect(r.content).toBe("He knows React [S1][S2]. He built dashboards [S2][S3].");
    expect(r.citations.map((c) => c.label)).toEqual([1, 2, 3]);
  });

  it("flags uncited answers", () => {
    expect(verifyAnswer("Rent is due monthly.", [src("Rent is due monthly.")]).status).toBe("unverified");
  });

  it("recognises the NOT_FOUND sentinel", () => {
    expect(verifyAnswer("NOT_FOUND", [src("x")]).status).toBe("not_found");
  });

  it("normalises numbers", () => {
    expect(numbersIn("1,200 and 3.50 and 7 and 2024")).toEqual(["1200", "3.5", "2024"]);
  });
});

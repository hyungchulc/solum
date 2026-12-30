import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { forestProposalReviewDigest, forestProposalReviewInput } from "./forestReview.js";

/**
 * The digest an approval carries (#524): the SHA-256 of the exact change the owner reviewed — id, path, layer,
 * mode, base revision and the text. The desktop review card hashes the same canonical text; the daemon recomputes
 * it over the Memory Forest's pending proposal at the commit boundary. The known-answer value below is the same in
 * the desktop test (`ForestProposalsCard.test.tsx`), so the two sides cannot drift apart silently.
 */
describe("the reviewed-proposal digest (#524)", () => {
  const base = {
    id: "prop-1", path: "projects/roadmap.md", layer: "ltm", mode: "append", baseRevision: "rev-120",
    content: "- Added the Q1 milestone to the roadmap.",
  };

  it("hashes the canonical reviewed fields to a fixed SHA-256 hex digest", () => {
    expect(forestProposalReviewInput(base)).toBe('[1,"prop-1","projects/roadmap.md","ltm","append","rev-120","- Added the Q1 milestone to the roadmap."]');
    const digest = forestProposalReviewDigest(base);
    expect(digest).toBe("a764d4c5a3c01f8ba1d6ce60c195076d68d3894355ca2d35acca0decd0255dd7");
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(forestProposalReviewDigest({ ...base })).toBe(digest);
  });

  it("agrees with Node's SHA-256 of the canonical text, for ASCII, UTF-8 and long proposals", () => {
    for (const content of ["", "abc", "- Added the Q1 milestone to the roadmap.", "한글 메모리 🌲 — naïve", "a".repeat(5_000)]) {
      const proposal = { ...base, content };
      expect(forestProposalReviewDigest(proposal)).toBe(createHash("sha256").update(forestProposalReviewInput(proposal), "utf8").digest("hex"));
    }
  });

  it("changes with any reviewed field and keeps the fields apart", () => {
    const digest = forestProposalReviewDigest(base);
    for (const variant of [
      { ...base, content: `${base.content} ` },
      { ...base, content: `${base.content}\n` },
      { ...base, path: "projects/other.md" },
      { ...base, layer: "daily" },
      { ...base, mode: "replace" },
      { ...base, baseRevision: "rev-121" },
      { ...base, id: "prop-2" },
    ]) {
      expect(forestProposalReviewDigest(variant), JSON.stringify(variant)).not.toBe(digest);
    }
    // JSON quoting keeps a separator typed into one field from imitating another field's boundary.
    expect(forestProposalReviewInput({ ...base, id: 'prop-1","x' }))
      .not.toBe(forestProposalReviewInput({ ...base, id: "prop-1" }));
  });
});

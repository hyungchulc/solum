import { describe, expect, it } from "vitest";
import {
  isTaskExecutionTarget,
  MAX_ASSIGNEE_LENGTH,
  parseAssignee,
  parseTaskExecutionTarget,
  resolveTaskExecutionTarget,
  serializeTaskExecutionTarget,
  TASK_EXECUTION_TARGETS,
  type TaskRoutingInput,
} from "./taskRouting.js";

const pick = (input: TaskRoutingInput) => {
  const { target, reason } = resolveTaskExecutionTarget(input);
  return `${target}:${reason}`;
};

describe("task execution target values", () => {
  it("recognizes exactly the four selector values", () => {
    expect([...TASK_EXECUTION_TARGETS]).toEqual(["delegate", "auto", "local", "cloud"]);
    for (const target of TASK_EXECUTION_TARGETS) expect(isTaskExecutionTarget(target)).toBe(true);
    for (const value of ["", "AUTO", "manual_required", "toString", "constructor", null, undefined, 1, {}, []]) {
      expect(isTaskExecutionTarget(value), JSON.stringify(value)).toBe(false);
    }
  });

  it("reads a target name, an object, or its JSON text", () => {
    expect(parseTaskExecutionTarget("auto")).toEqual({ target: "auto" });
    expect(parseTaskExecutionTarget("local")).toEqual({ target: "local" });
    expect(parseTaskExecutionTarget("cloud")).toEqual({ target: "cloud" });
    expect(parseTaskExecutionTarget({ target: "auto" })).toEqual({ target: "auto" });
    expect(parseTaskExecutionTarget({ target: "delegate", assignee: "  Mina  " })).toEqual({ target: "delegate", assignee: "Mina" });
    expect(parseTaskExecutionTarget({ target: "auto", assignee: "Mina" })).toEqual({ target: "auto", assignee: "Mina" });
    expect(parseTaskExecutionTarget('{"assignee":"Mina","target":"delegate"}')).toEqual({ target: "delegate", assignee: "Mina" });
  });

  it("refuses a missing, blank, long or control-filled assignee, and an assignee on local or cloud", () => {
    expect(() => parseTaskExecutionTarget("delegate")).toThrow(/needs an assignee/);
    for (const bad of [undefined, "", "   ", 5, "Mina\nKim", "Mina\u0000", "가".repeat(MAX_ASSIGNEE_LENGTH + 1)]) {
      expect(() => parseTaskExecutionTarget({ target: "delegate", assignee: bad }), JSON.stringify(bad)).toThrow();
    }
    expect(() => parseTaskExecutionTarget({ target: "local", assignee: "Mina" })).toThrow(/cannot have an assignee/);
    expect(() => parseTaskExecutionTarget({ target: "cloud", assignee: "Mina" })).toThrow(/cannot have an assignee/);
    expect(() => parseTaskExecutionTarget({ target: "auto", assignee: "   " })).toThrow(/empty/);
  });

  it("counts assignee length by characters, not UTF-16 units", () => {
    for (const name of ["😀".repeat(MAX_ASSIGNEE_LENGTH), "가".repeat(MAX_ASSIGNEE_LENGTH)]) {
      expect(parseAssignee(` ${name} `)).toBe(name);
    }
  });

  it("refuses unknown fields, unknown targets, malformed JSON and other shapes", () => {
    for (const bad of ["", "  ", "AUTO", "manual_required", "{", "[1]", null, undefined, 5, [], { target: "manual_required" },
      { target: "constructor" }, { target: "toString" }, { target: "auto", extra: true }, { assignee: "Mina" }]) {
      expect(() => parseTaskExecutionTarget(bad), JSON.stringify(bad)).toThrow();
    }
    expect(() => parseTaskExecutionTarget('{"target":"delegate","assignee":"Mina"} trailing')).toThrow(/JSON/);
  });

  it("serializes to canonical JSON text and reads it back", () => {
    const cases = [
      [{ target: "local" }, '{"target":"local"}'],
      [{ target: "cloud" }, '{"target":"cloud"}'],
      [{ target: "auto" }, '{"target":"auto"}'],
      [{ target: "delegate", assignee: " Mina " }, '{"target":"delegate","assignee":"Mina"}'],
      [{ target: "auto", assignee: "Mina" }, '{"target":"auto","assignee":"Mina"}'],
    ] as const;
    for (const [value, text] of cases) {
      expect(serializeTaskExecutionTarget(value)).toBe(text);
      expect(parseTaskExecutionTarget(serializeTaskExecutionTarget(value))).toEqual(parseTaskExecutionTarget(value));
    }
    expect(serializeTaskExecutionTarget("cloud")).toBe('{"target":"cloud"}');
    expect(() => serializeTaskExecutionTarget({ target: "delegate" })).toThrow(/needs an assignee/);
  });
});

describe("explicit task targets", () => {
  it("delegates only to a valid named person and never puts the name in the explanation", () => {
    const decision = resolveTaskExecutionTarget({ target: "delegate", assignee: "  Mina  " });
    expect(decision).toEqual({ target: "delegate", reason: "explicit_delegate", detail: "Assigned to the named assignee.", assignee: "Mina" });
    expect(decision.detail).not.toContain("Mina");
    expect(pick({ target: "delegate" })).toBe("manual_required:missing_assignee");
    expect(pick({ target: "delegate", assignee: "   " })).toBe("manual_required:missing_assignee");
    expect(pick({ target: "delegate", assignee: "Mina\nKim" })).toBe("manual_required:invalid_assignee");
    expect(pick({ target: "delegate", assignee: "x".repeat(MAX_ASSIGNEE_LENGTH + 1) })).toBe("manual_required:invalid_assignee");
  });

  it("keeps human delegation separate from cloud quota and local policies", () => {
    expect(pick({ target: "delegate", assignee: "Mina", privateOnly: true, offline: true, hasQuotaHeadroom: false })).toBe("delegate:explicit_delegate");
  });

  it("runs local or asks for a manual choice when local is unavailable", () => {
    expect(pick({ target: "local" })).toBe("local:explicit_local");
    expect(pick({ target: "local", localAvailable: false })).toBe("manual_required:local_unavailable");
    expect(pick({ target: "local", hasQuotaHeadroom: false, privateOnly: true })).toBe("local:explicit_local");
  });

  it("runs cloud when chosen, but asks for a manual choice when no cloud agent is available", () => {
    expect(pick({ target: "cloud" })).toBe("cloud:explicit_cloud");
    expect(pick({ target: "cloud", hasQuotaHeadroom: false })).toBe("cloud:explicit_cloud");
    expect(pick({ target: "cloud", hasQuotaHeadroom: "unknown" })).toBe("cloud:explicit_cloud");
    expect(pick({ target: "cloud", cloudAvailable: false })).toBe("manual_required:cloud_unavailable");
  });

  it("never sends explicit cloud work that is local-only, private-only, offline or needs local execution to cloud", () => {
    const cases = [
      [{ requiresLocal: true }, "requires_local"],
      [{ localOnly: true }, "local_only"],
      [{ privateOnly: true }, "private_only"],
      [{ offline: true }, "offline"],
    ] as const;
    for (const [flags, reason] of cases) {
      expect(pick({ target: "cloud", cloudAvailable: true, ...flags })).toBe(`local:${reason}`);
      expect(pick({ target: "cloud", cloudAvailable: true, localAvailable: false, ...flags })).toBe(`manual_required:${reason}`);
    }
  });
});

describe("Auto task routing", () => {
  it.each([
    [{ requiresLocal: true }, "requires_local"],
    [{ localOnly: true }, "local_only"],
    [{ privateOnly: true }, "private_only"],
    [{ offline: true }, "offline"],
  ] as const)("keeps local work on this computer even with cloud headroom: %j", (flags, reason) => {
    expect(pick({ target: "auto", hasQuotaHeadroom: true, cloudAvailable: true, ...flags })).toBe(`local:${reason}`);
    expect(pick({ target: "auto", hasQuotaHeadroom: true, cloudAvailable: true, localAvailable: false, ...flags }))
      .toBe(`manual_required:${reason}`);
  });

  it("takes the first local constraint in a stable order", () => {
    expect(pick({ target: "auto", requiresLocal: true, localOnly: true, privateOnly: true, offline: true })).toBe("local:requires_local");
    expect(pick({ target: "auto", localOnly: true, privateOnly: true, offline: true })).toBe("local:local_only");
    expect(pick({ target: "auto", privateOnly: true, offline: true })).toBe("local:private_only");
    expect(pick({ target: "auto", offline: true })).toBe("local:offline");
  });

  it("falls back to local when cloud quota is exhausted, and asks for a manual choice without local", () => {
    expect(pick({ target: "auto", hasQuotaHeadroom: false })).toBe("local:cloud_quota_exhausted");
    expect(pick({ target: "auto", hasQuotaHeadroom: false, localAvailable: false })).toBe("manual_required:cloud_quota_exhausted");
  });

  it.each([undefined, null, "unknown"] as const)("never treats unknown cloud quota (%j) as infinite", (headroom) => {
    expect(pick({ target: "auto", hasQuotaHeadroom: headroom, cloudAvailable: true })).toBe("local:cloud_quota_unknown");
    expect(pick({ target: "auto", hasQuotaHeadroom: headroom, cloudAvailable: true, localAvailable: false }))
      .toBe("manual_required:cloud_quota_unknown");
  });

  it("falls back to local when cloud is unavailable, whether or not quota is known", () => {
    expect(pick({ target: "auto", cloudAvailable: false, hasQuotaHeadroom: true })).toBe("local:cloud_unavailable");
    expect(pick({ target: "auto", cloudAvailable: false, hasQuotaHeadroom: false })).toBe("local:cloud_unavailable");
    expect(pick({ target: "auto", cloudAvailable: false, localAvailable: false, hasQuotaHeadroom: true }))
      .toBe("manual_required:cloud_unavailable");
  });

  it("picks cloud when an eligible agent has confirmed headroom", () => {
    expect(resolveTaskExecutionTarget({ target: "auto", hasQuotaHeadroom: true })).toEqual({
      target: "cloud", reason: "cloud_selected", detail: "Cloud has an eligible agent with confirmed quota headroom.",
    });
    expect(pick({ target: "auto", cloudAvailable: true, hasQuotaHeadroom: true, assignee: "   " })).toBe("cloud:cloud_selected");
  });

  it("delegates to an explicit assignee once automatic routing can proceed", () => {
    expect(resolveTaskExecutionTarget({ target: "auto", hasQuotaHeadroom: true, assignee: "  Mina  " })).toEqual({
      target: "delegate", reason: "assignee_selected", detail: "An explicit assignee is set, so the task is delegated.", assignee: "Mina",
    });
    expect(pick({ target: "auto", hasQuotaHeadroom: true, assignee: "x".repeat(MAX_ASSIGNEE_LENGTH + 1) }))
      .toBe("manual_required:invalid_assignee");
  });

  it("keeps the stated priority: local constraint, then cloud headroom, then assignee, then cloud", () => {
    expect(pick({ target: "auto", privateOnly: true, hasQuotaHeadroom: true, assignee: "Mina" })).toBe("local:private_only");
    expect(pick({ target: "auto", hasQuotaHeadroom: false, assignee: "Mina" })).toBe("local:cloud_quota_exhausted");
    expect(pick({ target: "auto", hasQuotaHeadroom: "unknown", assignee: "Mina", localAvailable: false }))
      .toBe("manual_required:cloud_quota_unknown");
    expect(pick({ target: "auto", hasQuotaHeadroom: true, assignee: "Mina" })).toBe("delegate:assignee_selected");
  });

  it("never returns cloud when local work or unknown quota is present, and always gives a reason", () => {
    const inputs: TaskRoutingInput[] = [
      { target: "auto", requiresLocal: true, hasQuotaHeadroom: true },
      { target: "auto", localOnly: true, hasQuotaHeadroom: true },
      { target: "auto", privateOnly: true, hasQuotaHeadroom: true },
      { target: "auto", offline: true, hasQuotaHeadroom: true },
      { target: "auto", hasQuotaHeadroom: false },
      { target: "auto", hasQuotaHeadroom: null },
      { target: "auto", hasQuotaHeadroom: "unknown" },
      { target: "auto", hasQuotaHeadroom: true, cloudAvailable: false },
    ];
    for (const input of inputs) {
      const decision = resolveTaskExecutionTarget(input);
      expect(decision.target, JSON.stringify(input)).not.toBe("cloud");
      expect(decision.reason).toBeTruthy();
      expect(decision.detail.length).toBeGreaterThan(0);
    }
  });

  it("refuses an invalid target or input", () => {
    expect(() => resolveTaskExecutionTarget({ target: "bogus" } as unknown as TaskRoutingInput)).toThrow(/Unknown/);
    expect(() => resolveTaskExecutionTarget(null as unknown as TaskRoutingInput)).toThrow(/object/);
  });
});

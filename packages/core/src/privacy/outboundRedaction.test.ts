import { describe, expect, it } from "vitest";
import { redactOutbound, restoreOutbound, type OutboundReplacement } from "./outboundRedaction.js";

describe("redactOutbound", () => {
  it("replaces e-mail addresses and phone numbers with stable numbered placeholders", () => {
    const text = "Email Dana at dana.lee@example.com or call 415-555-0132. The same address dana.lee@example.com again.";
    const result = redactOutbound(text);
    expect(result.text).toBe("Email Dana at [EMAIL_1] or call [PHONE_1]. The same address [EMAIL_1] again.");
    expect(result.replacements).toEqual([
      { placeholder: "[EMAIL_1]", kind: "email", value: "dana.lee@example.com" },
      { placeholder: "[PHONE_1]", kind: "phone", value: "415-555-0132" },
    ]);
  });

  it("redacts international, Korean and North American phone forms and leaves dates, versions and times alone", () => {
    const text =
      "Call +46 73 968 03 95 or +82 10-1234-5678, or the office 02-123-4567. Meeting on 2026-12-29 at 15:30, version 1.2.3, ref 2026-12-29-0001.";
    const result = redactOutbound(text);
    expect(result.text).toBe(
      "Call [PHONE_1] or [PHONE_2], or the office [PHONE_3]. Meeting on 2026-12-29 at 15:30, version 1.2.3, ref 2026-12-29-0001.",
    );
    expect(result.replacements.map((r) => r.value)).toEqual(["+46 73 968 03 95", "+82 10-1234-5678", "02-123-4567"]);
    expect(redactOutbound("(415) 555-0132 and +1 (415) 555-0132 and 415 555 0132").text).toBe(
      "[PHONE_1] and [PHONE_2] and [PHONE_3]",
    );
    expect(redactOutbound("Mobile 01012345678 and 010-1234-5678 and 02.123.4567").text).toBe(
      "Mobile [PHONE_1] and [PHONE_2] and [PHONE_3]",
    );
  });

  it("redacts only Luhn-valid card numbers", () => {
    const text = "Card 4242 4242 4242 4242, backup 4242424242424242, wrong 4242 4242 4242 4243, zeros 0000 0000 0000 0000.";
    expect(redactOutbound(text).text).toBe(
      "Card [CARD_1], backup [CARD_2], wrong 4242 4242 4242 4243, zeros 0000 0000 0000 0000.",
    );
    expect(redactOutbound("Card 4111 1111 1111 1111 and 5555-5555-5555-4444 and 4242 4242 4242 4242.").text).toBe(
      "Card [CARD_1] and [CARD_2] and [CARD_3].",
    );
  });

  it("redacts only checksum-valid Korean resident registration numbers", () => {
    const text = "ID 900101-1234568 and wrong 900101-1234567; also 900101 1234568.";
    const result = redactOutbound(text);
    expect(result.text).toBe("ID [ID_1] and wrong 900101-1234567; also [ID_2].");
    expect(result.replacements.map((r) => [r.kind, r.value])).toEqual([
      ["id", "900101-1234568"],
      ["id", "900101 1234568"],
    ]);
  });

  it("redacts names from memory, with Korean particles and Latin word boundaries", () => {
    const text = "김민수님께 전달했습니다. 이서연이 확인 중이고 Maya Chen and dana will join. 김민수 left. Danae is not. ";
    const names = ["김민수", "이서연", "Maya Chen", " Dana ", "김민수", "A"];
    const result = redactOutbound(text, { names });
    expect(result.text).toBe(
      "[PERSON_1]님께 전달했습니다. [PERSON_2]이 확인 중이고 [PERSON_3] and [PERSON_4] will join. [PERSON_1] left. Danae is not. ",
    );
    expect(result.replacements.map((r) => [r.kind, r.placeholder, r.value])).toEqual([
      ["person", "[PERSON_1]", "김민수"],
      ["person", "[PERSON_2]", "이서연"],
      ["person", "[PERSON_3]", "Maya Chen"],
      ["person", "[PERSON_4]", "dana"],
    ]);
  });

  it("lets the higher-priority kind win when two matches overlap", () => {
    const result = redactOutbound("dana@example.com and dana", { names: ["dana"] });
    expect(result.text).toBe("[EMAIL_1] and [PERSON_1]");
    expect(result.replacements).toEqual([
      { placeholder: "[EMAIL_1]", kind: "email", value: "dana@example.com" },
      { placeholder: "[PERSON_1]", kind: "person", value: "dana" },
    ]);
  });

  it("uses the scrubSecrets spans for keys and labelled passwords", () => {
    const key = redactOutbound("Use key sk-proj-abcdefghijklmnopqrstuvwxyz123456 to call.");
    expect(key.text).toBe("Use key [SECRET_1] to call.");
    expect(key.replacements).toEqual([
      { placeholder: "[SECRET_1]", kind: "secret", value: "sk-proj-abcdefghijklmnopqrstuvwxyz123456" },
    ]);
    const password = redactOutbound("login with password: hunter2Synthetic and password: hunter2Synthetic");
    expect(password.text).toBe("login with password: [SECRET_1] and password: [SECRET_1]");
    expect(password.replacements).toEqual([{ placeholder: "[SECRET_1]", kind: "secret", value: "hunter2Synthetic" }]);
  });

  it("never hands out a placeholder that already appears in the text", () => {
    const result = redactOutbound("Literal [EMAIL_1] and real a@example.com");
    expect(result.text).toBe("Literal [EMAIL_1] and real [EMAIL_2]");
    expect(restoreOutbound(result.text, result.replacements)).toBe("Literal [EMAIL_1] and real a@example.com");
  });

  it("round-trips English and Korean fixtures with restoreOutbound", () => {
    const en =
      "Email Dana at dana.lee@example.com or call 415-555-0132. The same address dana.lee@example.com again.";
    const enResult = redactOutbound(en);
    expect(restoreOutbound(enResult.text, enResult.replacements)).toBe(en);

    const ko = "김민수님께 010-1234-5678로 연락했습니다. 메일은 minsoo@example.com, 카드 4242 4242 4242 4242.";
    const koResult = redactOutbound(ko, { names: ["김민수"] });
    expect(koResult.text).toBe("[PERSON_1]님께 [PHONE_1]로 연락했습니다. 메일은 [EMAIL_1], 카드 [CARD_1].");
    expect(koResult.replacements.map((r) => [r.kind, r.value])).toEqual([
      ["person", "김민수"],
      ["phone", "010-1234-5678"],
      ["email", "minsoo@example.com"],
      ["card", "4242 4242 4242 4242"],
    ]);
    expect(restoreOutbound(koResult.text, koResult.replacements)).toBe(ko);
  });

  it("leaves text without personal data unchanged and handles empty input", () => {
    expect(redactOutbound("")).toEqual({ text: "", replacements: [] });
    expect(redactOutbound("The quick brown fox jumps over the lazy dog.")).toEqual({
      text: "The quick brown fox jumps over the lazy dog.",
      replacements: [],
    });
    expect(redactOutbound("IP 192.168.0.1 port 8080, time 15:30:00, money 12,345,678, year 2026.").replacements).toEqual([]);
  });

  it("is deterministic and does not find its own placeholders again", () => {
    const text = "Write to a@example.com or call 010-1234-5678.";
    const first = redactOutbound(text), second = redactOutbound(text);
    expect(first).toEqual(second);
    expect(redactOutbound(first.text)).toEqual({ text: first.text, replacements: [] });
  });
});

describe("restoreOutbound", () => {
  it("restores in one pass and leaves unknown placeholders as they are", () => {
    const replacements: OutboundReplacement[] = [
      { placeholder: "[PERSON_1]", kind: "person", value: "[EMAIL_1]" },
      { placeholder: "[EMAIL_1]", kind: "email", value: "a@example.com" },
    ];
    expect(restoreOutbound("[PERSON_1] wrote to [EMAIL_1] and [PHONE_9]", replacements)).toBe(
      "[EMAIL_1] wrote to a@example.com and [PHONE_9]",
    );
  });

  it("returns the text as it is when there is nothing to restore", () => {
    expect(restoreOutbound("[EMAIL_1]", [])).toBe("[EMAIL_1]");
    expect(restoreOutbound("", [{ placeholder: "[EMAIL_1]", kind: "email", value: "a@example.com" }])).toBe("");
  });
});

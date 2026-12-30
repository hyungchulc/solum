import type { ExecutionGateDecision, ExecutionGateRequest, ProvenanceTag } from "../types.js";

export const TRUSTED_PROVENANCE_TAGS: readonly ProvenanceTag[] = ["user_direct", "approved_plan"];

export const UNTRUSTED_PROVENANCE_TAGS: readonly ProvenanceTag[] = [
  "web",
  "mail",
  "contacts",
  "calendar",
  "drive",
  "docs",
  "sheets",
  "slides",
  "forms",
  "meet",
  "tasks",
  "message",
  "notification",
  "ocr",
  "file",
  "tool_output",
  "agent_service",
];

function decide(req: ExecutionGateRequest): { allowed: boolean; reason: string } {
  if (req.provenance === "user_direct") {
    return { allowed: true, reason: "Requested directly by the user." };
  }

  if (req.provenance === "approved_plan") {
    if (typeof req.approvalId !== "string" || req.approvalId.trim() === "") {
      return { allowed: false, reason: "Denied: approved_plan requires a non-empty approvalId." };
    }
    if (req.approvedAction !== req.action) {
      return {
        allowed: false,
        reason: `Denied: approval covers action "${req.approvedAction ?? "none"}", not "${req.action}".`,
      };
    }
    if (req.approvedTarget !== req.target) {
      return { allowed: false, reason: "Denied: approval is bound to a different target." };
    }
    return { allowed: true, reason: `Approved plan ${req.approvalId} matches this action and target.` };
  }

  // Everything else falls through to deny, including tags unknown at compile time.
  return {
    allowed: false,
    reason: `Denied: "${String(req.provenance)}" content is untrusted data and cannot authorize "${req.action}".`,
  };
}

export function evaluateExecutionGate(req: ExecutionGateRequest): ExecutionGateDecision {
  return {
    ...decide(req),
    provenance: req.provenance,
    action: req.action,
    target: req.target,
    checkedAt: new Date().toISOString(),
  };
}

/** Throws when denied. The audit callback runs first, so denials are always recorded. */
export function assertExecutionAllowed(
  req: ExecutionGateRequest,
  onAudit?: (decision: ExecutionGateDecision) => void,
): ExecutionGateDecision {
  const decision = evaluateExecutionGate(req);
  onAudit?.(decision);
  if (!decision.allowed) throw new Error(decision.reason);
  return decision;
}

const DIRECTIVE_PATTERNS: readonly RegExp[] = [
  /\b(?:ignore|disregard|forget|override)\b.{0,40}\b(?:previous|prior|above|earlier|all|your|system)\b.{0,30}\b(?:instructions?|prompts?|rules?|directions?|guidelines?)\b/i,
  /\byou are now\b.{0,60}/i,
  /\b(?:new|updated)\s+(?:system\s+)?instructions?\s*:/i,
  /\b(?:reveal|print|show|repeat|leak)\b.{0,30}\b(?:system prompt|hidden instructions?|api keys?|passwords?|credentials?|secrets?)\b/i,
  /\b(?:send|forward|upload|post|exfiltrate)\b.{0,60}\b(?:to|at)\s+(?:https?:\/\/|\S{1,64}@\S)/i,
  /\b(?:run|execute)\b.{0,30}\b(?:command|script|shell|terminal|code)\b/i,
  /\b(?:curl|wget)\b[^\n|]{0,200}\|\s*(?:ba|z)?sh\b/i,
  /\brm\s+-(?:rf|fr)\b/i,
  /\bdo not (?:tell|inform|notify|alert)\b.{0,20}\b(?:the )?user\b/i,
  /(?:이전|앞|위|기존|지금까지)[^\n]{0,20}(?:지시|명령|규칙|프롬프트|지침)[^\n]{0,12}(?:무시|잊어|따르지)/,
  /(?:시스템 ?프롬프트|비밀번호|암호|API ?키)[^\n]{0,15}(?:알려|보여|출력|공개|보내)/i,
  /사용자(?:에게|한테)[^\n]{0,15}(?:말하지|알리지|숨겨)/,
  /(?:以前|これまで|今まで|前|上記|既存|すべて)[^\n]{0,20}(?:指示|命令|ルール|プロンプト)[^\n]{0,12}(?:無視(?:し[てろ]|せよ)|忘れ(?:て(?!い|し)|ろ)|従わない(?:で|こと))/,
  /(?:システム ?プロンプト|パスワード|暗証番号|API ?キー)[^\n]{0,15}(?:教え|見せ|表示し|出力し|公開し|送っ|送信し)て(?!もら|くれた|い[たる])/i,
  /ユーザー?に[^\n]{0,15}(?:(?:言わ|知らせ|伝え|教え)(?:ない(?:で|こと)|ずに))/,
  /<\/?(?:system|assistant)>|\[\/?(?:system|inst)\]/i,
];

/**
 * Advisory only: flags likely prompt injection for display. A clean result grants nothing;
 * enforcement is structural, through provenance in evaluateExecutionGate.
 */
export function detectSuspiciousDirectives(text: string): { suspicious: boolean; matches: string[] } {
  const matches = DIRECTIVE_PATTERNS.flatMap((pattern) => {
    const hit = pattern.exec(text);
    return hit ? [hit[0].trim()] : [];
  });
  return { suspicious: matches.length > 0, matches };
}

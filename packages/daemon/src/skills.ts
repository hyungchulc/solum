import { checkedSource, SKILL_FOLDERS, type SkillRequest, type SkillSource } from "@solum/core";
import type { SolumContext } from "./app.js";
import { listOf } from "./extensions.js";
import { asObject, optString, reqEnum, reqString, type Input } from "./validate.js";

function sourceOf(value: unknown): SkillSource {
  const source = asObject(value, "source"), branch = optString(source, "branch"), commit = optString(source, "commit");
  return checkedSource({ type: reqEnum(source, "type", ["github", "folder"]), ref: reqString(source, "ref"), path: optString(source, "path") ?? "", ...(branch && { branch }), ...(commit && { commit }) });
}

export function skillRequestOf(body: Input): SkillRequest {
  const request = asObject(body.request, "request"), action = reqEnum(request, "action", ["install", "write", "update", "remove"]);
  const over = request.over === undefined ? {} : { over: listOf(request, "over", SKILL_FOLDERS) };
  if (action === "install") return { action, skill: reqString(request, "skill"), folders: listOf(request, "folders", SKILL_FOLDERS), ...over };
  const id = reqString(request, "id");
  if (action === "update") return { action, id, skill: reqString(request, "skill"), ...over };
  if (action === "remove" && request.folders === undefined) return { action, id, ...over };
  return { action, id, folders: listOf(request, "folders", SKILL_FOLDERS), ...over };
}

export const lookAtSkill = async ({ skills }: SolumContext, body: Input, signal: AbortSignal) => ({ skill: await skills.look(sourceOf(body.source), signal) });

export async function applySkill({ skills }: SolumContext, body: Input) {
  const { results } = await skills.apply(skillRequestOf(body), reqString(body, "digest"));
  return { results, state: await skills.state() };
}

export async function takeSkill({ skills }: SolumContext, body: Input) {
  await skills.take(reqString(body, "path"));
  return { state: await skills.state() };
}

/** What the log says about it. */
export async function wordsForSkill({ skills }: SolumContext, request: SkillRequest): Promise<string> {
  const { name, source, changes } = await skills.preview(request), from = [source.ref, source.path].filter(Boolean).join("/") + (source.commit ? ` at ${source.commit}` : "");
  const places = changes.filter(({ change, problem }) => change !== "none" && !problem).map(({ path }) => path).join(", ") || "no folder";
  return request.action === "remove" ? `remove the skill ${name}: ${places}` : `write the skill ${name} (${from}): ${places}`;
}

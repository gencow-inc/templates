/** gencow/lib/publish-check.ts — 게시를 막는 까닭(PUBLISH_BLOCKED의 details.blockers) */
import { and, eq, sql } from "drizzle-orm";
import { chunks, documents, sources } from "../schema";
import { COSTLY_MODELS, readConfig, validateConfig } from "./config";
import { appSecret } from "./token";

export type Blocker = "NO_APP_SECRET" | "NO_SEARCHABLE_SOURCE" | "NO_AGENT_DAILY_LIMIT" | "NO_APP_DAILY_LIMIT" | "INVALID_CONFIG";
/** 게시를 막지 않고 확인 창에 알리는 것 */
export type PublishWarning = "COSTLY_MODEL";

export async function hasSearchableChunk(db: any, agentId: number): Promise<boolean> {
  const rows = await db.select({ one: sql`1` }).from(chunks).innerJoin(documents, eq(documents.id, chunks.documentId)).innerJoin(sources, eq(sources.id, documents.sourceId))
    .where(and(eq(chunks.agentId, agentId), eq(documents.enabled, true), eq(sources.enabled, true))).limit(1);
  return rows.length > 0;
}

export async function publishBlockers(db: any, agent: { id: number; draftConfig: unknown }, g: { dailyAnswerLimit: number | null }, settings: { dailyAnswerLimit: number | null } | null): Promise<Blocker[]> {
  const out: Blocker[] = [];
  if (!appSecret()) out.push("NO_APP_SECRET");
  if (!(await hasSearchableChunk(db, agent.id))) out.push("NO_SEARCHABLE_SOURCE");
  if (g.dailyAnswerLimit === null) out.push("NO_AGENT_DAILY_LIMIT");
  if (settings?.dailyAnswerLimit == null) out.push("NO_APP_DAILY_LIMIT");
  if (validateConfig(readConfig(agent.draftConfig)).length) out.push("INVALID_CONFIG");
  return out;
}

export function publishWarnings(agent: { draftConfig: unknown }): PublishWarning[] {
  return COSTLY_MODELS.includes(readConfig(agent.draftConfig).model) ? ["COSTLY_MODEL"] : [];
}

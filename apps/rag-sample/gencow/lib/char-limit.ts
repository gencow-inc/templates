/**
 * gencow/lib/char-limit.ts — 에이전트당 읽은 글자 수 상한. 관리자가 설정에서 정하고, 정하지 않았으면 MAX_AGENT_CHARS다.
 * 자료를 만들 때(actions/sources.ts), 색인할 때(lib/ingest.ts), 웹 쪽을 고를 때(actions/web-sources.ts) 같은 값을 쓴다.
 */
import { eq } from "drizzle-orm";
import { settings } from "../schema";
import { MAX_AGENT_CHARS } from "../constants";

export async function agentCharLimit(db: any): Promise<number> {
  const [row] = await db.select({ v: settings.agentCharLimit }).from(settings).where(eq(settings.id, 1)).limit(1);
  return row?.v ?? MAX_AGENT_CHARS;
}

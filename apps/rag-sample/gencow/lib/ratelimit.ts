/**
 * gencow/lib/ratelimit.ts — DB의 원자적 카운터(고정 창). 키에 원문 IP를 넣지 않는다(부르는 쪽이 해시한다).
 */
import { lt, sql } from "drizzle-orm";
import { rateCounters } from "../schema";

type Db = any;
/** 칸을 하나 올리고 이 창의 수를 돌려준다 */
export async function hitCounter(db: Db, key: string, windowSec: number, now = Date.now()): Promise<number> {
  const at = new Date(now), edge = new Date(now - windowSec * 1000).toISOString();
  const stale = sql`${rateCounters.windowStart} <= ${edge}::timestamp`;
  const [row] = await db.insert(rateCounters).values({ key, windowStart: at, count: 1 })
    .onConflictDoUpdate({
      target: rateCounters.key,
      set: {
        count: sql`CASE WHEN ${stale} THEN 1 ELSE ${rateCounters.count} + 1 END`,
        windowStart: sql`CASE WHEN ${stale} THEN ${at.toISOString()}::timestamp ELSE ${rateCounters.windowStart} END`,
      },
    }).returning({ count: rateCounters.count, windowStart: rateCounters.windowStart });
  return row.count;
}
/** 넘으면 다시 보낼 때까지의 초를 돌려준다 */
export async function overLimit(db: Db, key: string, rate: { max: number; windowSec: number }, now = Date.now()): Promise<number | null> {
  const count = await hitCounter(db, key, rate.windowSec, now);
  return count > rate.max ? rate.windowSec : null;
}
export async function pruneCounters(db: Db, before: Date): Promise<number> {
  return (await db.delete(rateCounters).where(lt(rateCounters.windowStart, before)).returning({ key: rateCounters.key })).length;
}

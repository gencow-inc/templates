/** test/fixtures/sources.ts — 수집 시험이 같이 쓰는 도우미. 지어낸 자료만 쓴다 */
import { sql } from "drizzle-orm";
import { uploadFileSource } from "../../gencow/actions/sources.ts";
import { runConvertDocument } from "../../gencow/lib/data/system.ts";
import type { ConvertFn } from "../../gencow/lib/ingest.ts";
import { AppError } from "../../gencow/lib/errors.ts";
import { core, eq, makeEnv, type Env } from "../harness.ts";

export async function setup() {
  const e = await makeEnv();
  const owner = await e.admin();
  const agentId = (await e.run(owner, "agent_create", { name: "안내", template: "blank" })).agentId as number;
  /** 변환 워크플로의 가짜. 시험이 `convert`를 갈아 끼운다 */
  const wf = {
    calls: [] as Parameters<ConvertFn>[0][], runs: [] as { documentId: number; token: string }[], outcomes: [] as string[],
    convert: (async () => ({ markdown: "# 휴가 규정\n\n연차는 입사일 기준으로 15일이다." })) as ConvertFn,
  };
  e.extra["rag.convert"] = async (args) => {
    wf.runs.push(args);
    const r = await runConvertDocument(e.ctx.anon, args, async (i) => { wf.calls.push(i); return wf.convert(i); });
    wf.outcomes.push(r.outcome);
  };
  return { e, owner, agentId, wf };
}

/** 화면이 하는 일: 액션이 돌려준 표로 변환 워크플로를 시작한다 */
export const startConvert = (e: Env, ticket?: { documentId: number; token: string }) => { if (ticket) e.ctx.queue.push({ delay: 0, name: "rag.convert", args: ticket }); };

export async function upload(e: Env, userId: string, agentId: number, name: string, body: string | Uint8Array, type = "") {
  const actor = await e.actor(userId);
  const r = await e.asUser(userId, (c) => uploadFileSource(c, actor, agentId, new File([body as BlobPart], name, { type })));
  if ("convert" in r) startConvert(e, r.convert);
  return r;
}
export async function uploadFail(e: Env, userId: string, agentId: number, name: string, body: string | Uint8Array) {
  try { await upload(e, userId, agentId, name, body); } catch (err) { if (err instanceof AppError) return err.code; throw err; }
  throw new Error(`실패를 기대했지만 ${name}을 올렸습니다`);
}

export const sourceOf = async (e: Env, id: number) => (await e.ctx.system.select().from(core.sources).where(eq(core.sources.id, id)))[0];
export const docOf = async (e: Env, sourceId: number) => (await e.ctx.system.select().from(core.documents).where(eq(core.documents.sourceId, sourceId)))[0];
export const jobsOf = async (e: Env, sourceId: number) => e.ctx.system.select().from(core.ingestJobs).where(eq(core.ingestJobs.sourceId, sourceId));
export const chunksOf = async (e: Env, sourceId: number): Promise<{ ordinal: number; text: string; agent_id: number; section_ref: { path: string[] }; tsv: string; dims: number }[]> =>
  (await e.pg.query<any>(`select c.ordinal, c.text, c.agent_id, c.section_ref, c.tsv::text as tsv, vector_dims(c.embedding) as dims from chunks c join documents d on d.id = c.document_id where d.source_id = ${Number(sourceId)} order by c.ordinal`)).rows;
/** 검색 모듈과 같은 조인: 켜진 자료의 켜진 문서의 조각 */
export async function searchable(e: Env, agentId: number): Promise<string[]> {
  const r: any = await e.ctx.system.execute(sql`select c.text from chunks c join documents d on d.id = c.document_id join sources s on s.id = d.source_id
    where c.agent_id = ${agentId} and d.enabled and s.enabled order by c.id`);
  return r.rows.map((x: any) => x.text as string);
}
export const totalChunks = async (e: Env) => Number((await e.pg.query<{ n: number }>("select count(*)::int n from chunks")).rows[0].n);

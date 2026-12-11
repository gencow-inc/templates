/**
 * gencow/lib/search.ts — 검색 모듈 하나. 검색 SQL은 여기에만 있다. 팀·공개 접근 모듈은 자기 DB로 이것을 실행한다.
 * 두 글자 키워드 검색과 의미 검색을 함께 돌려 순위를 합치고(RRF) 재순위를 매긴다.
 *  - 모든 질의가 조각·문서·자료를 조인하고 `agent_id = ?`와 "켜진 문서, 켜진 자료"를 질의 안에 건다. 받은 뒤 거르지 않는다.
 *  - 의미 검색은 같은 트랜잭션에서 `hnsw.iterative_scan`을 먼저 켠다(끄면 달라고 한 건수보다 적게 올 수 있다).
 *  - 질문 임베딩이 실패해도 키워드 검색은 돈다.
 * 로그에 질문과 자료 내용을 남기지 않는다.
 */
import { sql, type SQL } from "drizzle-orm";
import { ANSWER_EVIDENCE, ANSWER_PER_DOC, ANSWER_RERANK, EMBED_QUERY_CHARS, RERANK_DOC_CHARS, RERANK_QUERY_CHARS, RERANK_RETRY_MS, RERANK_TIMEOUT_MS, RRF_K, SEARCH_CANDIDATES } from "../constants";
import type { AiClient } from "./ai";
import { bigramQueryTerms, qaKey } from "./pure";
import type { ChunkHit, SearchStore, VerifiedAgentId } from "./data/types";

type Db = any;
const rowsOf = (r: any): any[] => (Array.isArray(r) ? r : r?.rows ?? []);
const FROM = sql`chunks ch join documents d on d.id = ch.document_id join sources s on s.id = d.source_id`;
/** 모든 검색 질의의 범위. 이 조건 없이 조각을 읽는 질의는 없다 */
const scope = (agentId: VerifiedAgentId): SQL => sql`ch.agent_id = ${agentId} and d.agent_id = ${agentId} and s.agent_id = ${agentId} and d.enabled and s.enabled`;
const ids = (rows: any[]) => rows.map((r) => Number(r.id));

/** 두 글자 토큰의 질의(OR). 한글 조각은 그대로, 한글이 없는 낱말(영문, 숫자)은 앞부분 일치 */
export function tsQueryOf(terms: string[]): string | null {
  const clean = terms.map((t) => t.replace(/['\\]/g, "")).filter(Boolean);
  return clean.length ? clean.map((t) => `'${t}'${/[가-힣]/.test(t) ? "" : ":*"}`).join(" | ") : null;
}

export function searchStore(db: Db): SearchStore {
  return {
    async keyword(agentId, terms, limit) {
      const q = tsQueryOf(terms);
      if (!q) return [];
      return ids(rowsOf(await db.execute(sql`select ch.id from ${FROM}, to_tsquery('simple', ${q}) as q(q)
        where ch.tsv @@ q.q and ${scope(agentId)} order by ts_rank(ch.tsv, q.q) desc, ch.id limit ${limit}`)));
    },
    async semantic(agentId, embedding, limit) {
      if (!embedding.length || !embedding.every(Number.isFinite)) return [];
      const vec = `[${embedding.join(",")}]`;
      // 전수 모양: 이 에이전트의 켜진 조각 전부에서 거리를 본다. 색인이 고른 후보를 받아서 거르지 않는다
      return ids(rowsOf(await db.transaction(async (tx: Db) => {
        await tx.execute(sql`set local hnsw.iterative_scan = 'strict_order'`);
        return tx.execute(sql`select ch.id from ${FROM} where ${scope(agentId)} order by ch.embedding <=> ${vec}::vector limit ${limit}`);
      })));
    },
    async findExactQa(agentId, key) {
      if (!key) return null;
      const [row] = rowsOf(await db.execute(sql`select ch.id from ${FROM}
        where ${scope(agentId)} and s.type = 'qa' and d.qa_keys @> array[${key}]::text[] order by d.updated_at desc, d.id desc, ch.ordinal limit 1`));
      return row ? Number(row.id) : null;
    },
    async loadChunks(agentId, wanted) {
      const list = wanted.filter((n) => Number.isInteger(n) && n > 0);
      if (!list.length) return [];
      const rows = rowsOf(await db.execute(sql`select ch.id, ch.document_id, ch.section_ref, ch.text, s.type as source_type, d.title, d.url from ${FROM}
        where ch.id in (${sql.join(list.map((n) => sql`${n}`), sql`, `)}) and ${scope(agentId)}`));
      const by = new Map<number, ChunkHit>(rows.map((r) => {
        const ref = typeof r.section_ref === "string" ? JSON.parse(r.section_ref) : r.section_ref;
        return [Number(r.id), { chunkId: Number(r.id), documentId: Number(r.document_id), sourceType: String(r.source_type), title: String(r.title), url: r.url ?? null, section: ref?.path ?? [], text: String(r.text) }];
      }));
      return list.flatMap((n) => by.get(n) ?? []);
    },
  };
}

/** 순위 융합(RRF). 목록에서의 순위만 쓴다 */
export function fuse(lists: number[][], k = RRF_K): number[] {
  const score = new Map<number, number>();
  for (const list of lists) list.forEach((id, i) => score.set(id, (score.get(id) ?? 0) + 1 / (k + i + 1)));
  return [...score.keys()].sort((x, y) => score.get(y)! - score.get(x)! || x - y);
}

/**
 * 재순위: 융합한 목록의 앞 `ANSWER_RERANK`건을 다시 줄 세운다. `ai.rerank`가 없거나 실패하거나 시간 안에 오지 않으면 융합 순서 그대로다.
 * 공급자 한도(429)만 잠깐 쉬고 한 번 더 부른다. 넣는 것은 이미 범위를 지난 조각뿐이다
 */
export async function rerankChunks(ai: AiClient, question: string, list: ChunkHit[]): Promise<ChunkHit[]> {
  const top = list.slice(0, ANSWER_RERANK);
  if (!ai.rerank || top.length < 2) return list;
  // 임베딩 입력(`embedInput`)처럼 제목과 섹션 경로를 앞에 붙인다. 뜻이 섹션 제목에만 있는 조각이 있다
  const docs = top.map((c) => `${[c.title, ...c.section].filter(Boolean).join(" > ")}\n${c.text}`.slice(0, RERANK_DOC_CHARS));
  const once = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([ai.rerank!(question.slice(0, RERANK_QUERY_CHARS), docs), new Promise<never>((_r, reject) => { timer = setTimeout(() => reject(new Error("rerank_timeout")), RERANK_TIMEOUT_MS); })]); }
    finally { clearTimeout(timer); }
  };
  try {
    const order = await once().catch(async (e) => { if ((e as any)?.status !== 429) throw e; await new Promise((r) => setTimeout(r, RERANK_RETRY_MS)); return once(); });
    const seen = new Set<number>(), next: ChunkHit[] = [];
    for (const i of order) if (top[i] && !seen.has(i)) { seen.add(i); next.push(top[i]); }
    top.forEach((c, i) => { if (!seen.has(i)) next.push(c); });
    return [...next, ...list.slice(top.length)];
  } catch { return list; }
}

/** 근거 고르기: 한 문서에서 최대 `perDoc`조각, 모두 `n`조각 */
export function pickEvidence(list: ChunkHit[], n = ANSWER_EVIDENCE, perDoc = ANSWER_PER_DOC): ChunkHit[] {
  const out: ChunkHit[] = [], per = new Map<number, number>(), seen = new Set<number>();
  for (const c of list) {
    const used = per.get(c.documentId) ?? 0;
    if (seen.has(c.chunkId) || used >= perDoc) continue;
    seen.add(c.chunkId); per.set(c.documentId, used + 1); out.push(c);
    if (out.length >= n) break;
  }
  return out;
}

export type Retrieval = {
  evidence: ChunkHit[];
  mode: "hybrid" | "keyword";
  /** 질문 임베딩이 실패했으면 그 오류(402인지 부르는 쪽이 본다) */
  embedError?: unknown;
};

/**
 * 답변의 근거 고르기. 키워드 + 의미 → RRF → 재순위 → 문서당·전체 상한 → Q&A 우선.
 * Q&A 우선(유사도 기준값 없음): ① 질문 키가 같은 켜진 Q&A는 검색과 무관하게 1번 ② 아니면 고른 근거 안의 가장 앞선 Q&A 조각을 1번으로 옮긴다.
 */
export async function retrieve(o: { search: SearchStore; ai: AiClient; agentId: VerifiedAgentId; question: string; /** 임베딩 입력(후속 질문은 앞 질문을 덧붙인다). 키워드와 Q&A 키는 지금 질문만 쓴다 */ embedText?: string; signal?: AbortSignal }): Promise<Retrieval> {
  const { search, ai, agentId, question } = o;
  const keyword = search.keyword(agentId, bigramQueryTerms(question), SEARCH_CANDIDATES);
  keyword.catch(() => {}); // 아래에서 기다릴 때 받는다
  let vector: number[] | undefined, embedError: unknown;
  try { [vector] = await ai.embed([(o.embedText ?? question).slice(0, EMBED_QUERY_CHARS)], o.signal); }
  catch (e) { embedError = e; }
  const [kw, sem, exactId] = await Promise.all([keyword, vector ? search.semantic(agentId, vector, SEARCH_CANDIDATES) : Promise.resolve([]), search.findExactQa(agentId, qaKey(question))]);
  const fused = await search.loadChunks(agentId, fuse([kw, sem]));
  const ranked = o.signal?.aborted ? fused : await rerankChunks(ai, question, fused);
  const [exact] = exactId === null ? [] : await search.loadChunks(agentId, [exactId]);
  let evidence = pickEvidence(exact ? [exact, ...ranked] : ranked);
  if (!exact) {
    const i = evidence.findIndex((c) => c.sourceType === "qa");
    if (i > 0) evidence = [evidence[i], ...evidence.slice(0, i), ...evidence.slice(i + 1)];
  }
  return { evidence, mode: vector ? "hybrid" : "keyword", ...(embedError === undefined ? {} : { embedError }) };
}

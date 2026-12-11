/**
 * gencow/lib/answer/citations.ts — 인용 번호의 검증과 다시 매기기, 근거 참조, 방문자에게 보이는 출처.
 * 번호가 하나도 없는 답은 방문자에게 출처를 보이지 않는다.
 */
import type { EvidenceRef } from "../../schema";
import type { PublicSource } from "../../shared/protocol";
import type { ChunkHit } from "../data/types";

/** 준 근거에 없는 번호는 지운다 */
export function validateCitations(answer: string, n: number): { text: string; used: number[] } {
  const used = new Set<number>();
  const text = answer.replace(/\[(\d+(?:\s*,\s*\d+)*)\]/g, (_m, g: string) => {
    const ok = g.split(",").map((x) => Number(x.trim())).filter((x) => Number.isInteger(x) && x >= 1 && x <= n);
    ok.forEach((x) => used.add(x));
    return ok.map((x) => `[${x}]`).join("");
  }).replace(/[ \t]+([.,])/g, "$1").trim();
  return { text, used: [...used].sort((x, y) => x - y) };
}

/** 쓰인 근거를 준 순서대로 1부터 빈 번호 없이 다시 매긴다. 글의 번호는 한 번에 바꾼다 */
export function renumberCitations(text: string, used: number[]): { text: string; map: Map<number, number> } {
  const map = new Map<number, number>(used.map((no, i) => [no, i + 1]));
  return { text: text.replace(/\[(\d+)\]/g, (m, g: string) => (map.has(Number(g)) ? `[${map.get(Number(g))}]` : m)), map };
}

/** 링크는 웹 자료의 http(s) 주소만 */
const webUrl = (c: ChunkHit) => (c.sourceType === "web" && c.url && /^https?:\/\//i.test(c.url) ? c.url : undefined);

/** `messages.evidence`: 준 조각 전부. 본문은 저장하지 않는다. 인용한 것이 1..k, 나머지는 준 순서대로 그 뒤 번호다(번호가 겹치지 않는다) */
export function evidenceRefs(given: ChunkHit[], used: number[]): EvidenceRef[] {
  const cited = new Set(used);
  const order = [...used.map((no) => no - 1), ...given.map((_c, i) => i).filter((i) => !cited.has(i + 1))];
  return order.map((i, at) => {
    const c = given[i], url = webUrl(c);
    return { documentId: c.documentId, chunkId: c.chunkId, no: at + 1, cited: at < used.length, title: c.title, ...(url ? { url } : {}) };
  });
}

/** 이어 쓴 글의 인용: 주어진 번호만 남기고 번호는 바꾸지 않는다(앞 글의 번호와 맞아야 한다) */
export function keepCitations(answer: string, allowed: Set<number>): { text: string; used: number[] } {
  const used = new Set<number>();
  const text = answer.replace(/\[(\d+(?:\s*,\s*\d+)*)\]/g, (_m, g: string) => {
    const ok = g.split(",").map((x) => Number(x.trim())).filter((x) => allowed.has(x));
    ok.forEach((x) => used.add(x));
    return ok.map((x) => `[${x}]`).join("");
  });
  return { text, used: [...used].sort((x, y) => x - y) };
}

/** 상한에서 끊긴 답의 끝에 반만 남은 인용 번호(`[1`, `[1, `)를 지운다 */
export const dropCutCitation = (answer: string) => answer.replace(/\s*\[[\d,\s]*$/, "");

/** 모델의 답 글과 준 조각에서 저장할 글과 근거 참조를 만든다 */
export function applyCitations(raw: string, given: ChunkHit[]): { content: string; evidence: EvidenceRef[]; noCitation: boolean } {
  const v = validateCitations(raw, given.length);
  return { content: renumberCitations(v.text, v.used).text, evidence: evidenceRefs(given, v.used), noCitation: !v.used.length };
}

/** 방문자에게 보이는 출처: 인용한 근거만, 허용한 필드만 */
export const citedSources = (refs: EvidenceRef[] | null | undefined): PublicSource[] =>
  (refs ?? []).filter((r) => r.cited).sort((a, b) => a.no - b.no).map((r) => ({ no: r.no, title: r.title, ...(r.url ? { url: r.url } : {}) }));

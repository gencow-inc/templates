/**
 * gencow/lib/ai-fake.ts — 가짜 AI. 시험과, AI가 없는 로컬 런타임에서 화면을 확인할 때만 쓴다. 검색 품질을 말할 수 없는 가짜 벡터다.
 */
import { EMBED_DIM } from "../constants";
import type { AiClient, CompleteInput } from "./ai";
import { NO_BASIS_MARK } from "./answer/nobasis";
import { bigramQueryTerms, bigramText } from "./pure";

const terms = (text: string) => text.normalize("NFC").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2).slice(0, 2000);
/** 낱말과 두 글자 묶음을 1536칸에 해시로 흩뿌린다. 같은 낱말을 가진 글끼리 가깝다(결정적) */
export function fakeEmbed(text: string): number[] {
  const v = new Array(EMBED_DIM).fill(0);
  const add = (s: string, w: number) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } v[(h >>> 0) % EMBED_DIM] += w; };
  for (const term of terms(text.slice(0, 4000))) { add(term, 1); for (let i = 0; i + 2 <= term.length; i++) add("bi:" + term.slice(i, i + 2), 0.5); }
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  if (!n) { v[0] = 1; return v; }
  return v.map((x) => x / n);
}

/** 질문과 근거에 겹치는 두 글자가 없으면 근거 없음 표시를 낸다(로컬에서 근거 없음 화면을 볼 수 있게) */
function fakeReply(o: CompleteInput): string {
  const prompt = String(o.messages.at(-1)?.content ?? "");
  const question = /<질문>\n([\s\S]*?)\n<\/질문>/.exec(prompt)?.[1] ?? "";
  const first = /<근거 번호="1"[^>]*>\n([\s\S]*?)\n<\/근거>/.exec(prompt)?.[1] ?? "";
  const evidence = new Set(bigramText(prompt.split("<질문>")[0]).split(" "));
  const q = bigramQueryTerms(question);
  if (q.length && !q.some((t) => evidence.has(t))) return NO_BASIS_MARK;
  const line = first.split("\n").map((x) => x.trim()).find(Boolean) ?? "";
  return `**로컬 확인용 가짜 답변**입니다. 실제 AI를 부르지 않았습니다.\n\n- 근거 1의 첫 줄: ${line.slice(0, 160)} [1]`;
}

export const fakeAiClient = (): AiClient => ({
  async embed(texts) { return texts.map(fakeEmbed); },
  async *stream(o) {
    const text = fakeReply(o);
    for (let i = 0; i < text.length; i += 6) {
      await new Promise((r) => setTimeout(r, 60));
      if (o.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
      yield text.slice(i, i + 6);
    }
    o.onFinish?.({ inputTokens: Math.ceil(String(o.messages.at(-1)?.content ?? "").length / 2), outputTokens: Math.ceil(text.length / 2) });
  },
  async complete(o) { const text = fakeReply(o); return { text, inputTokens: 100, outputTokens: Math.ceil(text.length / 2) }; },
});

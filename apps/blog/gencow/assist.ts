import { generateText } from "ai";
import { v } from "@gencow/core";
import { createGencowAI } from "./ai";
import { requireOwner } from "./posts";
import { procedure } from "./runtime";

const MODEL = "gpt-5.4-mini";
const MAX_BODY = 12_000;

const PROMPTS = {
  summary: "다음 블로그 글을 한국어로 한두 문장(120자 이내) 요약해라. 요약 문장만 출력해라.",
  tags: "다음 블로그 글에 어울리는 태그를 3~5개 제안해라. 짧은 명사, 쉼표로 구분해 한 줄로만 출력해라. # 기호는 쓰지 마라.",
  improve: "다음 마크다운 글에서 고치면 좋은 점을 한국어 불릿 3~5개로 제안해라. 본문을 다시 쓰지 말고 제안만 해라.",
} as const;

/** AI는 제안만 반환한다. 저장하지 않는다. */
export const suggest = procedure.mutation
  .name("ai.suggest")
  .input(v.object({
    kind: v.string(),
    title: v.string(),
    body: v.string(),
  }))
  .handler(async ({ context: ctx, input }) => {
    await requireOwner(ctx);
    const system = PROMPTS[input.kind as keyof typeof PROMPTS];
    if (!system) throw new Error("알 수 없는 제안 종류입니다.");
    if (!input.body.trim()) throw new Error("본문을 먼저 써 주세요.");
    const ai = createGencowAI();
    const result = await generateText({
      model: ai.languageModel(MODEL),
      system,
      messages: [{ role: "user", content: `제목: ${input.title}\n\n${input.body.slice(0, MAX_BODY)}` }],
      abortSignal: AbortSignal.timeout(25_000),
    });
    return { kind: input.kind, text: result.text.trim() };
  });

/** 설정 값과 코드 값의 화면 말 */
import { MODELS, MODEL_LABEL, TEMPLATE_LABEL } from "../../../gencow/lib/config";

export type Option = { value: string; label: string };
const options = <T extends string>(values: readonly T[], labels: Record<T, string>): Option[] => values.map((v) => ({ value: v, label: labels[v] }));

export const MODEL_OPTIONS = options(MODELS, { ...MODEL_LABEL, quality: `${MODEL_LABEL.quality} (비용 높음)` });
/** 비용이 큰 등급을 고를 때와 게시할 때의 경고(2026-11-29 dev 측정) */
export const COSTLY_MODEL_WARNING = "고품질은 같은 길이의 답에 경제형보다 크레딧이 약 100배 듭니다. 게시하면 하루 답변 한도 안에서도 비용이 크게 늘 수 있습니다.";
export const CHANNEL_LABEL: Record<string, string> = { chat: "검색 화면", preview: "미리보기" };

const VALUE_LABELS: Record<string, Record<string, string>> = { "instructions.template": TEMPLATE_LABEL, model: MODEL_LABEL };
/** 게시 확인의 앞 값·새 값을 글로 */
export function changeText(path: string, v: unknown): string {
  if (v === null || v === undefined) return "—";
  const s = String(v);
  return VALUE_LABELS[path]?.[s] ?? (s || "비어 있음");
}

export const BLOCKERS: Record<string, { text: string; tab?: "sources" | "guardrails" | "playground" | "settings"; link?: string }> = {
  NO_APP_SECRET: { text: "서버에 RAG_APP_SECRET이 없어 검색 화면을 열 수 없습니다. 설치한 사람이 환경 변수로 정해야 합니다." },
  NO_SEARCHABLE_SOURCE: { text: "검색할 수 있는 읽힌 자료가 없습니다.", tab: "sources", link: "자료로 가기" },
  NO_AGENT_DAILY_LIMIT: { text: "이 에이전트의 하루 답변 한도가 없습니다.", tab: "guardrails", link: "가드레일에서 정하기" },
  NO_APP_DAILY_LIMIT: { text: "앱 전체의 하루 답변 한도가 없습니다.", tab: "settings", link: "설정에서 정하기" },
  INVALID_CONFIG: { text: "설정에 올바르지 않은 값이 있습니다.", tab: "playground", link: "플레이그라운드에서 고치기" },
};

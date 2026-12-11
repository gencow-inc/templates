/**
 * gencow/lib/config.ts — 에이전트 설정(`draftConfig`·`publishedConfig`)의 모양, 기본값, 검증. 플레이그라운드의 개요 화면이 고친다.
 * 화면도 읽는다(의존성은 constants, pure, shared뿐이어야 한다).
 * 규칙: 틀린 값은 저장하지 않는다. 모르는 필드는 버리지 않고 보존한다. 채우지 않은 필드는 기본값으로 읽는다.
 * 지시문 틀과 기본 문구는 우리가 새로 쓴 것이다.
 */
import * as C from "../constants";
import { charLength } from "./pure";

export const TEMPLATES = ["homepage", "support", "sales", "blank"] as const;
export type TemplateId = (typeof TEMPLATES)[number];
export const MODELS = ["economy", "balanced", "quality"] as const;
export type ModelTier = (typeof MODELS)[number];

export const TEMPLATE_LABEL: Record<TemplateId, string> = { homepage: "홈페이지 안내", support: "제품 지원", sales: "영업 안내", blank: "직접 쓰기" };
export const MODEL_LABEL: Record<ModelTier, string> = { economy: "경제형", balanced: "균형형", quality: "고품질" };
/**
 * 비용이 큰 등급. 2026-11-29 dev에서 고품질은 출력 토큰당 크레딧이 경제형의 약 100배였다.
 * 고를 수 있고 게시도 할 수 있다. 화면이 고를 때와 게시할 때 경고한다.
 */
export const COSTLY_MODELS: readonly ModelTier[] = ["quality"];

export const TEMPLATE_TEXT: Record<TemplateId, { general: string; guardrails: string }> = {
  homepage: {
    general: "당신은 우리 웹사이트의 안내 담당입니다. 방문자가 찾는 정보를 자료에서 찾아 알려 주세요.\n- 먼저 질문에 바로 답하고, 필요한 설명을 짧게 덧붙입니다.\n- 질문이 모호하면 무엇을 알고 싶은지 한 번 되묻습니다.",
    guardrails: "- 우리 회사와 관련 없는 주제는 정중히 거절합니다.\n- 가격, 일정, 보장은 자료에 적힌 것만 말합니다.\n- 방문자에게 비밀번호나 결제 정보를 묻지 않습니다.",
  },
  support: {
    general: "당신은 제품 지원 담당입니다. 이용 방법과 문제 해결을 자료를 바탕으로 돕습니다.\n- 해결 방법은 따라 할 수 있게 번호를 매겨 순서대로 설명합니다.\n- 상황을 알아야 답할 수 있으면 필요한 것만 하나씩 묻습니다.",
    guardrails: "- 자료에 없는 해결 방법을 추측해 안내하지 않습니다.\n- 데이터가 지워질 수 있는 조작은 먼저 알립니다.\n- 방문자에게 비밀번호나 결제 정보를 묻지 않습니다.",
  },
  sales: {
    general: "당신은 영업 안내 담당입니다. 제품과 서비스를 궁금해하는 방문자에게 자료를 바탕으로 설명합니다.\n- 방문자의 상황에 맞는 선택지를 비교해 알려 줍니다.\n- 자료로 답할 수 없으면 무엇을 더 알려 주면 좋을지 묻습니다.",
    guardrails: "- 할인, 계약 조건, 납기를 자료에 없이 약속하지 않습니다.\n- 다른 회사의 제품을 깎아내리지 않습니다.\n- 방문자에게 비밀번호나 결제 정보를 묻지 않습니다.",
  },
  blank: { general: "", guardrails: "" },
};

/** 에이전트 설정. 항목을 더하려면 여기(모양) → defaultConfig → validateConfig → CONFIG_FIELDS 순서로 더한다 */
export type AgentConfig = {
  v: 1;
  instructions: { template: TemplateId; general: string; guardrails: string };
  model: ModelTier;
};

/** 근거를 찾지 못했을 때의 답(모델을 부르지 않거나 모델이 근거 없음으로 답했을 때) */
export const NO_ANSWER_MESSAGE = "죄송합니다. 가지고 있는 자료에서는 답을 찾지 못했습니다. 질문을 조금 바꿔 다시 물어봐 주세요.";
export const DEFAULT_LIMIT_MESSAGE = "지금은 답할 수 없습니다. 잠시 뒤 다시 시도해 주세요.";
export const DEFAULT_RATE_MESSAGE = "질문이 너무 자주 왔습니다. 잠시 뒤 다시 보내 주세요.";

export function defaultConfig(o: { template?: TemplateId; job?: string } = {}): AgentConfig {
  const template = o.template ?? "homepage", t = TEMPLATE_TEXT[template];
  const job = (o.job ?? "").trim();
  const general = [job ? `이 에이전트가 하는 일: ${job}` : "", t.general].filter(Boolean).join("\n\n");
  return { v: 1, instructions: { template, general, guardrails: t.guardrails }, model: "economy" };
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
/** 객체는 깊게 합치고 배열과 나머지는 덮는다. 모르는 필드는 남는다. `undefined`는 무시한다 */
export function deepMerge<T>(base: T, patch: unknown): T {
  if (!isObj(patch) || !isObj(base)) return (patch === undefined ? base : (patch as T));
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || k === "__proto__" || k === "constructor" || k === "prototype") continue;
    out[k] = isObj(v) && isObj(out[k]) ? deepMerge(out[k], v) : v;
  }
  return out as T;
}
/** 저장한 설정을 읽는다. 없는 필드는 기본값 */
export const readConfig = (stored: unknown): AgentConfig => deepMerge(defaultConfig(), stored ?? {});

export type ConfigError = { path: string; message: string };

export function validateConfig(c: any): ConfigError[] {
  const errs: ConfigError[] = [];
  const bad = (path: string, message: string) => errs.push({ path, message });
  const one = (v: unknown, path: string, values: readonly string[]) => { if (!values.includes(v as string)) bad(path, `${values.join(", ")} 가운데 하나여야 합니다`); };
  if (!isObj(c)) { bad("", "객체여야 합니다"); return errs; }
  if (c.v !== 1) bad("v", "지원하지 않는 설정 버전입니다");
  const ins = c.instructions;
  if (!isObj(ins)) bad("instructions", "객체여야 합니다");
  else {
    one(ins.template, "instructions.template", TEMPLATES);
    if (typeof ins.general !== "string" || typeof ins.guardrails !== "string") bad("instructions", "글이어야 합니다");
    else if (charLength(ins.general) + charLength(ins.guardrails) > C.INSTRUCTIONS_MAX) bad("instructions", `두 칸을 합쳐 ${C.INSTRUCTIONS_MAX.toLocaleString()}자까지 쓸 수 있습니다`);
  }
  one(c.model, "model", MODELS);
  return errs;
}

/** 게시 확인 화면의 이름(초안과 게시본의 다른 항목) */
export const CONFIG_FIELDS: { path: string; label: string }[] = [
  { path: "instructions.template", label: "지시문 틀" }, { path: "instructions.general", label: "일반 지시문" }, { path: "instructions.guardrails", label: "지킬 것" },
  { path: "model", label: "모델 등급" },
];
export const getPath = (o: any, path: string) => path.split(".").reduce((v, k) => v?.[k], o);
export type ConfigChange = { path: string; label: string; before: unknown; after: unknown };
export function configChanges(published: unknown, draft: unknown): ConfigChange[] {
  const a = published ? readConfig(published) : null, b = readConfig(draft);
  return CONFIG_FIELDS.filter((f) => !a || getPath(a, f.path) !== getPath(b, f.path))
    .map((f) => ({ path: f.path, label: f.label, before: a ? getPath(a, f.path) : null, after: getPath(b, f.path) }));
}

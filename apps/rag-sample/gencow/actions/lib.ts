/**
 * gencow/actions/lib.ts — 액션 정의 형식과 입력 검증.
 * 모든 액션은 판정표의 verb를 선언한다. verb 없는 액션은 등록에 실패한다.
 */
import { AppError } from "../lib/errors";
import { VERBS, type Verb } from "../lib/roles";
import type { Actor, Ctx } from "../lib/types";

export type { Actor, Ctx };
export type Schema = { type: "string" | "number" | "boolean" | "array" | "object" | "any"; description?: string; enum?: string[]; maxLength?: number; minimum?: number; maximum?: number; maxItems?: number; integer?: boolean; nullable?: boolean; items?: Schema; properties?: Record<string, Schema>; required?: string[] };

export type ActionDef = {
  name: string; kind: "read" | "write";
  /** "signed_in"은 로그인만 확인한다. 그 액션은 처리 안에서 호출자를 직접 확인해야 한다(me, session_start) */
  verb: Verb | "signed_in";
  input: Schema;
  handler: (ctx: Ctx, actor: Actor, input: any) => Promise<any>;
};
export const SIGNED_IN_ACTIONS = ["me", "session_start"];

export const REGISTRY: Record<string, ActionDef> = {};
export function defineAction(def: ActionDef) {
  if (REGISTRY[def.name]) throw new Error(`중복 액션: ${def.name}`);
  if (def.verb !== "signed_in" && !(def.verb in VERBS)) throw new Error(`verb가 없는 액션: ${def.name}`);
  if (def.verb === "signed_in" && !SIGNED_IN_ACTIONS.includes(def.name)) throw new Error(`로그인만 확인하는 액션은 정해져 있습니다: ${def.name}`);
  REGISTRY[def.name] = def;
  return def;
}

export const S = {
  str: (extra: Partial<Schema> = {}): Schema => ({ type: "string", ...extra }),
  num: (extra: Partial<Schema> = {}): Schema => ({ type: "number", ...extra }),
  int: (extra: Partial<Schema> = {}): Schema => ({ type: "number", integer: true, minimum: 0, maximum: 2_147_483_647, ...extra }),
  bool: (): Schema => ({ type: "boolean" }),
  any: (): Schema => ({ type: "any" }),
  enm: (values: readonly string[]): Schema => ({ type: "string", enum: [...values] }),
  arr: (items: Schema, extra: Partial<Schema> = {}): Schema => ({ type: "array", items, ...extra }),
  obj: (properties: Record<string, Schema> = {}, required: string[] = []): Schema => ({ type: "object", properties, required }),
  /** null을 허용 */
  nul: (s: Schema): Schema => ({ ...s, nullable: true }),
};

export function validate(schema: Schema, value: any, path = ""): string[] {
  const errs: string[] = [];
  const t = schema.type, at = path || "입력";
  if (value === undefined || t === "any") return errs;
  if (value === null) return schema.nullable ? errs : [`${at}: 비울 수 없습니다`];
  if (t === "string") {
    if (typeof value !== "string") return [`${at}: 글이어야 합니다`];
    if (schema.enum && !schema.enum.includes(value)) errs.push(`${at}: ${schema.enum.join(", ")} 가운데 하나여야 합니다`);
    if (schema.maxLength && value.length > schema.maxLength) errs.push(`${at}: ${schema.maxLength}자 이하여야 합니다`);
  } else if (t === "number") {
    if (typeof value !== "number" || !Number.isFinite(value) || (schema.integer && !Number.isInteger(value))) return [`${at}: ${schema.integer ? "정수" : "숫자"}여야 합니다`];
    if (schema.minimum !== undefined && value < schema.minimum) errs.push(`${at}: ${schema.minimum} 이상이어야 합니다`);
    if (schema.maximum !== undefined && value > schema.maximum) errs.push(`${at}: ${schema.maximum} 이하여야 합니다`);
  } else if (t === "boolean") { if (typeof value !== "boolean") return [`${at}: 켜기/끄기 값이어야 합니다`]; }
  else if (t === "array") {
    if (!Array.isArray(value)) return [`${at}: 목록이어야 합니다`];
    const max = schema.maxItems ?? 500;
    if (value.length > max) errs.push(`${at}: ${max}개 이하여야 합니다`);
    if (schema.items) value.slice(0, max).forEach((x, i) => errs.push(...validate(schema.items!, x, `${path}[${i}]`)));
  } else if (t === "object") {
    if (typeof value !== "object" || Array.isArray(value)) return [`${at}: 객체여야 합니다`];
    for (const r of schema.required ?? []) if (value[r] === undefined) errs.push(`${path ? path + "." : ""}${r}: 필수입니다`);
    for (const [k, sub] of Object.entries(schema.properties ?? {})) errs.push(...validate(sub, value[k], `${path ? path + "." : ""}${k}`));
  }
  return errs;
}
export function checkInput(schema: Schema, input: any) {
  const value = input ?? {};
  if (typeof value !== "object" || Array.isArray(value)) throw new AppError("VALIDATION_FAILED", "입력은 객체여야 합니다.");
  const errs = validate(schema, value);
  if (errs.length) throw new AppError("VALIDATION_FAILED", `입력이 올바르지 않습니다: ${errs.slice(0, 5).join("; ")}`, { errors: errs.slice(0, 20) });
  return value;
}

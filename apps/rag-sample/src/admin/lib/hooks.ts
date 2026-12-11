/**
 * 라우터(경로 기반, 의존성 없음)와 액션 호출.
 * 서버 데이터는 useRead가 가진다. zustand에 복사해 두 벌로 만들지 않는다.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useMutation, useQuery } from "@gencow/react";
import { api } from "../../gencow/api";

export const origin = window.location.origin;

// ── 라우터 ──
export function useLocation() {
  const [loc, setLoc] = useState(() => window.location.pathname + window.location.search);
  useEffect(() => {
    const on = () => setLoc(window.location.pathname + window.location.search);
    window.addEventListener("popstate", on); window.addEventListener("nav", on);
    on();
    return () => { window.removeEventListener("popstate", on); window.removeEventListener("nav", on); };
  }, []);
  return loc;
}
export function go(to: string, replace = false) { window.history[replace ? "replaceState" : "pushState"]({}, "", to); window.dispatchEvent(new Event("nav")); }
export const query = (loc: string) => new URLSearchParams(loc.split("?")[1] ?? "");
/** 지금 주소의 질의 값 하나를 바꾼다. 거르기·탭·쪽은 주소에 둔다 */
export function setQuery(patch: Record<string, string | number | null | undefined>, replace = true) {
  const q = new URLSearchParams(window.location.search);
  for (const [k, v] of Object.entries(patch)) { if (v === null || v === undefined || v === "") q.delete(k); else q.set(k, String(v)); }
  const s = q.toString();
  go(window.location.pathname + (s ? `?${s}` : ""), replace);
}

// ── 액션 ──
export type ErrCopy = { what: string; why: string; next: string };
export type ActError = { code: string; message: string; copy?: ErrCopy; details?: any };
export type Res<T> = { ok: true; result: T; requestId: string } | { ok: false; error: ActError; requestId?: string };
export class ActionFailure extends Error { constructor(public err: ActError, public requestId?: string) { super(err.message); } }
export const errText = (e: unknown) => (e instanceof ActionFailure ? e.err.message : e instanceof Error ? e.message : String(e));
export const errCode = (e: unknown) => (e instanceof ActionFailure ? e.err.code : "");

export function useFn(def: any): (args: any) => Promise<any> {
  const m = useMutation(def) as any; const ref = useRef(m); ref.current = m;
  return useCallback((args: any) => ref.current.mutateAsync(args), []);
}
// 쓰기가 끝날 때마다 올리는 번호. 읽기의 입력에 넣어, 실시간 알림이 오지 않는 환경(로컬 런타임)에서도 다시 읽게 한다
let nonce = 0;
const nonceListeners = new Set<() => void>();
export function bump() { nonce++; nonceListeners.forEach((f) => f()); }
const subscribeNonce = (f: () => void) => { nonceListeners.add(f); return () => { nonceListeners.delete(f); }; };

/** 읽기 액션. 다시 읽는 동안에는 앞의 결과를 보여 준다. `pollMs`를 주면 그 간격으로 다시 읽는다 */
export function useRead<T = any>(name: string, input: Record<string, unknown> = {}, o: { skip?: boolean; pollMs?: number | null } = {}) {
  const n = useSyncExternalStore(subscribeNonce, () => nonce);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!o.pollMs || o.skip) return;
    const t = window.setInterval(() => setTick((x) => x + 1), o.pollMs);
    return () => window.clearInterval(t);
  }, [o.pollMs, o.skip]);
  const { data, error, isLoading } = useQuery(api.actions.read, o.skip ? "skip" : ({ name, input: { ...input, _n: `${n}.${tick}` }, origin } as any)) as { data?: Res<T>; error?: unknown; isLoading?: boolean };
  const key = name + JSON.stringify(input), last = useRef<{ key: string; data?: Res<T> }>({ key });
  if (last.current.key !== key) last.current = { key };
  if (data) last.current.data = data;
  const shown = o.skip ? undefined : (data ?? last.current.data);
  return {
    data: shown && shown.ok ? (shown.result as T) : undefined,
    error: shown && !shown.ok ? shown.error : error ? ({ code: "INTERNAL", message: String((error as any)?.message ?? error) } as ActError) : undefined,
    loading: !!isLoading && !shown,
  };
}

export function useAct() {
  const run = useFn(api.actions.run);
  return useCallback(async <T = any,>(name: string, input: Record<string, unknown> = {}, opts: { quiet?: boolean } = {}): Promise<T> => {
    const r = (await run({ name, input, origin })) as Res<T>;
    if (!r.ok) throw new ActionFailure(r.error, r.requestId);
    if (!opts.quiet) bump();
    return r.result;
  }, [run]);
}

/** 읽기 액션을 한 번 부른다(내보내기처럼 구독하지 않는 읽기) */
export function useCall() {
  const run = useFn(api.actions.run);
  return useCallback(async <T = any,>(name: string, input: Record<string, unknown> = {}): Promise<T> => {
    const r = (await run({ name, input, origin })) as Res<T>;
    if (!r.ok) throw new ActionFailure(r.error, r.requestId);
    return r.result;
  }, [run]);
}

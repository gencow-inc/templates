/**
 * src/lib/theme.ts — 밝은 테마와 어두운 테마. 선택지는 "시스템", "라이트", "다크"이고 처음에는 시스템 설정을 따른다.
 * 고른 값은 이 브라우저에만 저장한다(서버에 보내지 않는다). 저장소를 못 쓰면 시스템 설정을 따르고 오류를 내지 않는다.
 * 화면이 그려지기 전의 적용은 index.html 머리의 스크립트가 한다. 그 스크립트와 여기의 열쇠 이름(THEME_KEY), 판정(resolveTheme)이 같아야 한다(test/theme.test.ts가 지킨다).
 * 테마는 html의 `dark` 클래스와 `color-scheme`만 바꾼다. 배치, 문구, 동작은 건드리지 않는다.
 */
import { useSyncExternalStore } from "react";

export type ThemeMode = "system" | "light" | "dark";
export const THEME_KEY = "rag-theme";
export const THEME_LABEL: Record<ThemeMode, string> = { system: "시스템", light: "라이트", dark: "다크" };
export const parseMode = (v: unknown): ThemeMode => (v === "light" || v === "dark" ? v : "system");
export const resolveTheme = (mode: ThemeMode, systemDark: boolean): "light" | "dark" => (mode === "system" ? (systemDark ? "dark" : "light") : mode);

const media = typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
const readStored = (): ThemeMode => { try { return parseMode(window.localStorage.getItem(THEME_KEY)); } catch { return "system"; } };
let mode: ThemeMode = typeof window !== "undefined" ? readStored() : "system";
let snapshot = { mode, resolved: resolveTheme(mode, !!media?.matches) };
const listeners = new Set<() => void>();
/** 테마를 바꾸는 동안 html에 붙는 클래스. styles.css가 이 클래스 아래의 전환 효과를 끈다 */
export const SWITCHING = "theme-switching";
let switchSeq = 0;
function apply() {
  const resolved = resolveTheme(mode, !!media?.matches);
  snapshot = { mode, resolved };
  if (typeof document !== "undefined") {
    const root = document.documentElement, changed = root.classList.contains("dark") !== (resolved === "dark");
    // 테마가 바뀌는 순간에만 색 전환 효과를 끈다. 요소마다 걸린 150ms 전환 때문에 단추와 입력창이 이전 테마 색으로 잠깐 남지 않게 한다
    if (changed) root.classList.add(SWITCHING);
    root.classList.toggle("dark", resolved === "dark"); root.style.colorScheme = resolved;
    if (changed) {
      void window.getComputedStyle(document.body).color; // 전환이 꺼진 채로 새 색을 바로 계산하게 한다
      const seq = ++switchSeq;
      window.setTimeout(() => { if (seq === switchSeq) root.classList.remove(SWITCHING); }, 0); // 적용이 끝나면 hover·focus 전환을 되돌린다
    }
  }
  listeners.forEach((f) => f());
}
export function setThemeMode(next: ThemeMode) {
  mode = next;
  try { if (next === "system") window.localStorage.removeItem(THEME_KEY); else window.localStorage.setItem(THEME_KEY, next); } catch { /* 저장소를 못 쓰는 브라우저: 이 탭에서만 적용한다 */ }
  apply();
}
if (typeof window !== "undefined") {
  apply();
  media?.addEventListener?.("change", apply); // "시스템"은 시스템 설정이 바뀌면 따라간다
  window.addEventListener("storage", (e) => { if (e.key === THEME_KEY || e.key === null) { mode = readStored(); apply(); } }); // 다른 탭에서 바꾼 값
}
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
export function useTheme() { return useSyncExternalStore(subscribe, () => snapshot); }

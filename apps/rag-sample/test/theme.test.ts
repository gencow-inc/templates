/**
 * 화면의 테마: 두 테마의 대비, 그려지기 전의 적용, 저장 값의 해석.
 * 대비는 src/styles.css의 변수 값으로 계산한다(WCAG 2의 상대 휘도). 본문 4.5:1, 큰 글자와 아이콘·경계 3:1.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { THEME_KEY, THEME_LABEL, parseMode, resolveTheme } from "../src/lib/theme.ts";

const root = join(import.meta.dirname, ".."), css = readFileSync(join(root, "src/styles.css"), "utf8");
function vars(selector: string): Record<string, string> {
  const m = new RegExp(`(^|\\n)${selector.replace(".", "\\.")}(, \\.light)? \\{([^}]*)\\}`).exec(css);
  assert.ok(m, `styles.css에 ${selector} 블록이 있다`);
  return Object.fromEntries([...m![3].matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6})\s*;/g)].map((x) => [x[1], x[2]]));
}
const lum = (hex: string) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

// [글자색, 바탕색, 최소 대비, 어디에 쓰는가]
const TEXT = 4.5, LARGE = 3;
const PAIRS: [string, string, number, string][] = [
  ["foreground", "background", TEXT, "본문"], ["foreground", "card", TEXT, "카드의 본문"], ["foreground", "muted", TEXT, "질문 카드"], ["foreground", "accent", TEXT, "가리킨 줄, 메뉴의 가리킨 항목"],
  ["foreground", "secondary", TEXT, "고른 메뉴"], ["popover-foreground", "popover", TEXT, "메뉴와 선택 상자"], ["foreground", "highlight", TEXT, "가리킨 부분, 눌러 간 근거"],
  ["muted-foreground", "background", TEXT, "보조 글"], ["muted-foreground", "card", TEXT, "카드의 보조 글"], ["muted-foreground", "muted", TEXT, "폐기 표시, 확정 전 근거 번호"], ["muted-foreground", "highlight", TEXT, "가리킨 부분의 보조 글"],
  ["primary-foreground", "primary", TEXT, "주 단추, 근거 목록의 번호"], ["primary", "background", TEXT, "링크"], ["primary", "card", TEXT, "카드의 링크"], ["primary", "highlight", TEXT, "강조 안의 링크"],
  ["success", "success-soft", TEXT, "검증됨, 근거 번호"], ["warning", "warning-soft", TEXT, "오래됨·주의, 멈춘 답"], ["danger", "danger-soft", TEXT, "오류, 만료"], ["info", "info-soft", TEXT, "안내"],
  ["success", "highlight", TEXT, "\"가리킨 부분\" 글자"], ["danger", "card", TEXT, "지우기 단추, 색인되지 않은 이유"], ["danger", "background", TEXT, "지우기 단추"],
  ["mark-foreground", "mark", TEXT, "발췌의 일치 부분"],
  ["primary", "card", LARGE, "초점 표시, 가리킨 부분의 테두리, 받는 중 표시"], ["ring", "background", LARGE, "초점 표시"], ["input", "card", LARGE, "입력 칸의 테두리"], ["input", "background", LARGE, "입력 칸의 테두리"],
  ["mark", "card", 1.15, "일치 부분의 바탕이 카드와 구별된다(글자 대비와 별개)"], ["highlight", "card", 1.05, "강조 바탕(테두리와 글자로도 표시한다)"],
];
for (const [name, selector] of [["밝은 테마", ":root"], ["어두운 테마", ".dark"]] as const) test(`${name}: 글자와 바탕의 대비가 기준을 넘는다`, () => {
  const v = { ...vars(":root"), ...vars(selector) };
  for (const [fg, bg, min, where] of PAIRS) {
    assert.ok(v[fg] && v[bg], `${fg}, ${bg} 변수가 있다`);
    const r = ratio(v[fg], v[bg]);
    assert.ok(r >= min, `${name} · ${where}: ${fg} ${v[fg]} / ${bg} ${v[bg]} = ${r.toFixed(2)} (기준 ${min})`);
  }
});

test("어두운 테마는 밝은 테마의 색 변수를 빠짐없이 다시 정한다(반지름 같은 색이 아닌 값은 뺀다)", () => {
  const light = Object.keys(vars(":root")), dark = Object.keys(vars(".dark"));
  assert.deepEqual(light.filter((k) => !dark.includes(k)), []);
  assert.ok(light.length >= 25);
});

test("테마 값의 해석: 처음과 모르는 값은 시스템 설정을 따르고, 고른 값이 시스템 설정보다 먼저다", () => {
  assert.deepEqual([parseMode(null), parseMode(undefined), parseMode(""), parseMode("blue"), parseMode("light"), parseMode("dark"), parseMode("system")], ["system", "system", "system", "system", "light", "dark", "system"]);
  assert.deepEqual([resolveTheme("system", true), resolveTheme("system", false), resolveTheme("light", true), resolveTheme("dark", false)], ["dark", "light", "light", "dark"]);
  assert.deepEqual(Object.keys(THEME_LABEL), ["system", "light", "dark"]);
  assert.deepEqual(Object.values(THEME_LABEL), ["시스템", "라이트", "다크"]);
});

test("화면이 그려지기 전에 테마를 적용한다: index.html 머리의 스크립트가 앱과 같은 열쇠와 판정을 쓰고, 저장소를 못 써도 오류를 내지 않는다", () => {
  const html = readFileSync(join(root, "index.html"), "utf8"), head = html.slice(0, html.indexOf("</head>"));
  const script = /<script>([\s\S]*?)<\/script>/.exec(head)?.[1];
  assert.ok(script, "머리에 스크립트가 있다(본문보다 먼저 돈다)");
  assert.ok(html.indexOf("<script>") < html.indexOf('<div id="root">'));
  assert.ok(script!.includes(`getItem("${THEME_KEY}")`));
  // 스크립트를 가짜 window로 돌려 본다: 저장 값 × 시스템 설정 × 저장소 사용 가능 여부
  const run = (stored: string | null, systemDark: boolean, storage: "ok" | "throws" | "none" = "ok", pathname = "/agents") => {
    const cls = new Set<string>(), style: Record<string, string> = {};
    const w: any = { matchMedia: () => ({ matches: systemDark }), location: { pathname } };
    if (storage === "ok") w.localStorage = { getItem: () => stored };
    else if (storage === "throws") Object.defineProperty(w, "localStorage", { get() { throw new Error("blocked"); } });
    new Function("window", "document", script!)(w, { documentElement: { classList: { add: (c: string) => cls.add(c) }, style } });
    return [cls.has("dark") ? "dark" : "light", style.colorScheme];
  };
  for (const stored of [null, "light", "dark", "system", "junk"]) for (const sys of [true, false]) {
    const want = resolveTheme(parseMode(stored), sys);
    assert.deepEqual(run(stored, sys), [want, want], `저장 값 ${stored}, 시스템 ${sys ? "어둡게" : "밝게"}`);
  }
  assert.deepEqual(run("dark", false, "throws"), ["light", "light"], "저장소가 막혀 있으면 시스템 설정을 따른다");
  assert.deepEqual(run(null, true, "none"), ["dark", "dark"]);
  const theme = readFileSync(join(root, "src/lib/theme.ts"), "utf8");
  assert.ok((theme.match(/try \{/g) ?? []).length >= 2, "저장소 읽기와 쓰기를 모두 try로 감싼다");
  assert.doesNotMatch(theme, /fetch|useAct|api\./, "테마를 서버에 보내지 않는다");
});

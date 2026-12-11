/**
 * src/main.tsx — 진입점 하나. `/admin…`과 `/login`은 관리 화면(src/admin/), 나머지는 랜딩(src/landing/)을 불러온다.
 * 랜딩은 관리 화면의 코드를 불러오지 않는다.
 */
import "@/styles.css";
import "@/lib/theme";

const root = document.getElementById("root")!, path = window.location.pathname;
if (/^\/(admin|login)(\/|$)/.test(path)) {
  // 관리 화면은 다른 페이지의 프레임 안에서 그리지 않는다
  if (window.top !== window.self) root.textContent = "이 화면은 다른 페이지 안에서 열 수 없습니다.";
  else void import("./admin/main").then((m) => m.mount(root));
} else void import("./landing/main").then((m) => m.mount(root));

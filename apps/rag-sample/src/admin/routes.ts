/** 관리 화면의 경로 표와 매개변수 해석. React에 기대지 않는다(시험이 그대로 읽는다) */
export const AGENT_TABS = ["playground", "sources", "guardrails", "conversations", "analytics", "settings"] as const;
export type AgentTab = (typeof AGENT_TABS)[number];
export type Route =
  | { page: "login" } | { page: "agents" } | { page: "new-agent" } | { page: "usage" } | { page: "team" }
  | { page: "agent"; agentId: number; tab: AgentTab }
  | { page: "not-found" };

export function parseRoute(path: string): Route {
  const [root, a, b, c, ...rest] = path.split("?")[0].split("/").filter(Boolean);
  if (root === "login" && !a) return { page: "login" };
  if (root !== "admin") return { page: "not-found" };
  if (!a) return { page: "agents" };
  if ((a === "usage" || a === "team") && !b) return { page: a };
  if (a === "agents") {
    if (!b) return { page: "agents" };
    if (b === "new" && !c) return { page: "new-agent" };
    const id = Number(b), tab = (c ?? "playground") as AgentTab;
    if (/^\d+$/.test(b) && id > 0 && AGENT_TABS.includes(tab) && !rest.length) return { page: "agent", agentId: id, tab };
  }
  return { page: "not-found" };
}
export const PATHS = { agents: "/admin/agents", newAgent: "/admin/agents/new", usage: "/admin/usage", team: "/admin/team", settings: "/admin/team?tab=settings" } as const;
export const agentPath = (id: number, tab: AgentTab = "playground") => `${PATHS.agents}/${id}/${tab}`;

export const AGENT_MENU: { group: string; items: { tab: AgentTab; label: string }[] }[] = [
  { group: "", items: [{ tab: "playground", label: "플레이그라운드" }] },
  { group: "만들기", items: [{ tab: "sources", label: "자료" }, { tab: "guardrails", label: "가드레일" }] },
  { group: "활동", items: [{ tab: "conversations", label: "대화" }, { tab: "analytics", label: "분석" }] },
  { group: "", items: [{ tab: "settings", label: "설정" }] },
];

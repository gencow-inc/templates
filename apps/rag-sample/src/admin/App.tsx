/** 로그인 확인 → me → 첫 관리자 정하기 → 관리자 확인 → 조직 틀 / 에이전트 틀 */
import { useEffect, useState, type ReactNode } from "react";
import { useAuth } from "@gencow/react";
import { Loading, ErrorNote, EmptyState, PAGE_NARROW, LinkButton } from "./components/ui";
import { Centered, AuthForm, NoAccess } from "./pages/Auth";
import { Shell } from "./components/Shell";
import { useAct, useLocation, useRead, go, type ActError, errText, errCode } from "./lib/hooks";
import { PATHS, parseRoute, type Route } from "./routes";
import type { Me } from "./lib/me";
import { resetStores } from "./stores/reset";
import { Agents } from "./pages/Agents";
import { NewAgent } from "./pages/NewAgent";
import { AgentPage } from "./pages/AgentPage";
import { Usage } from "./pages/Usage";
import { Team } from "./pages/Team";

const Full = ({ children }: { children?: ReactNode }) => <div className="grid min-h-dvh place-items-center"><Loading>{children}</Loading></div>;

export default function App() {
  const loc = useLocation();
  const { isAuthenticated, isLoading } = useAuth() as unknown as { isAuthenticated: boolean; isLoading: boolean };
  // 로그아웃하면 화면 상태 저장소를 모두 비운다
  useEffect(() => { if (!isLoading && !isAuthenticated) resetStores(); }, [isAuthenticated, isLoading]);
  if (isLoading) return <Full />;
  if (!isAuthenticated) return <AuthForm />;
  return <Authed route={parseRoute(loc)} loc={loc} />;
}

function Authed({ route, loc }: { route: Route; loc: string }) {
  const { data: me, error } = useRead<Me>("me");
  const act = useAct();
  const [startError, setStartError] = useState<ActError | null>(null);
  const active = me?.status === "active", isAdmin = active && me.role === "admin", setup = active && me.setupNeeded;
  // 관리자가 아직 없으면 지금 로그인한 사람이 첫 관리자가 된다
  useEffect(() => { if (setup) act("session_start").catch((e) => setStartError({ code: errCode(e), message: errText(e) })); }, [setup]);
  // 로그인한 뒤: 관리자는 관리 화면으로, 일반 사용자는 랜딩으로
  useEffect(() => {
    if (route.page !== "login" || !active || setup) return;
    if (isAdmin) go(PATHS.agents, true); else window.location.replace("/");
  }, [route.page, active, setup, isAdmin]);

  if (error ?? startError) return <Centered><div className="w-full max-w-sm"><ErrorNote error={error ?? startError} /></div></Centered>;
  if (!me) return <Full />;
  if (setup) return <Full>설정하는 중…</Full>;
  if (route.page === "login" && active) return <Full />;
  if (!isAdmin) return <NoAccess me={me} />;

  let page: ReactNode;
  if (route.page === "agents") page = <Agents />;
  else if (route.page === "new-agent") page = <NewAgent me={me} loc={loc} />;
  else if (route.page === "usage") page = <Usage me={me} loc={loc} />;
  else if (route.page === "team") page = <Team me={me} loc={loc} />;
  else if (route.page === "agent") page = <AgentPage key={route.agentId} me={me} agentId={route.agentId} tab={route.tab} loc={loc} />;
  else page = <div className={PAGE_NARROW}><EmptyState title="없는 화면입니다" action={<LinkButton to={PATHS.agents}>에이전트 목록</LinkButton>} /></div>;
  return <Shell me={me} route={route}>{page}</Shell>;
}

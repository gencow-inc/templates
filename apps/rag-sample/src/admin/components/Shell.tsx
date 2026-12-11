/**
 * 관리 화면의 틀.
 *  - 왼쪽 사이드바: 앱 이름, 주 메뉴, "관리" 묶음, 바닥(사용자와 역할, 테마와 로그아웃).
 *  - 에이전트 안에서는 주 메뉴 자리에 "모든 에이전트", 에이전트 바꾸기, 에이전트 메뉴가 온다.
 *  - 좁은 화면: 위 막대에서 사이드바를 시트로 연다.
 */
import type { ReactNode } from "react";
import { ArrowLeft, BarChart3, Bot, ChartColumn, FileText, FlaskConical, LogOut, MessagesSquare, Search, Settings2, ShieldCheck, Users, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Separator } from "@/components/ui/separator";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarHeader, SidebarInset, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarTrigger, useSidebar } from "@/components/ui/sidebar";
import { A, Note } from "./ui";
import { Brand } from "./Brand";
import { ThemeMenu } from "@/components/theme-menu";
import { signOut } from "@/lib/client";
import { APP_LABEL } from "../../../gencow/constants";
import { go, useRead } from "../lib/hooks";
import { AGENT_MENU, PATHS, agentPath, type AgentTab, type Route } from "../routes";
import type { Me } from "../lib/me";

const TAB_ICON: Record<AgentTab, LucideIcon> = {
  playground: FlaskConical, sources: FileText, guardrails: ShieldCheck, conversations: MessagesSquare,
  analytics: BarChart3, settings: Settings2,
};

function NavItem({ to, label, Icon, active }: { to: string; label: string; Icon?: LucideIcon; active: boolean }) {
  const { setOpenMobile } = useSidebar();
  return (
    <SidebarMenuItem>
      <SidebarMenuButton isActive={active} render={<A to={to} aria-current={active ? "page" : undefined} onClick={() => setOpenMobile(false)} />}>{Icon && <Icon aria-hidden="true" />}<span>{label}</span></SidebarMenuButton>
    </SidebarMenuItem>
  );
}

function OrgNav({ route }: { route: Route }) {
  return (
    <>
      <SidebarGroup>
        <SidebarGroupContent><SidebarMenu aria-label="주 메뉴">
          <NavItem to={PATHS.agents} label="에이전트" Icon={Bot} active={route.page === "agents" || route.page === "new-agent"} />
          <NavItem to={PATHS.usage} label="사용량" Icon={ChartColumn} active={route.page === "usage"} />
        </SidebarMenu></SidebarGroupContent>
      </SidebarGroup>
      <SidebarGroup>
        <SidebarGroupLabel>관리</SidebarGroupLabel>
        <SidebarGroupContent><SidebarMenu aria-label="관리 메뉴">
          <NavItem to={PATHS.team} label="사용자와 설정" Icon={Users} active={route.page === "team"} />
          <SidebarMenuItem><SidebarMenuButton render={<a href="/" />}><Search aria-hidden="true" /><span>검색 화면 보기</span></SidebarMenuButton></SidebarMenuItem>
        </SidebarMenu></SidebarGroupContent>
      </SidebarGroup>
    </>
  );
}

function AgentNav({ route }: { route: Route & { page: "agent" } }) {
  const { data } = useRead<{ items: { id: number; name: string }[] }>("agent_list");
  const { setOpenMobile } = useSidebar();
  const agents = data?.items ?? [];
  const current = agents.find((a) => a.id === route.agentId);
  return (
    <>
      <SidebarGroup>
        <SidebarGroupContent className="flex flex-col gap-2">
          <SidebarMenu><NavItem to={PATHS.agents} label="모든 에이전트" Icon={ArrowLeft} active={false} /></SidebarMenu>
          <Select value={String(route.agentId)} onValueChange={(v) => { setOpenMobile(false); go(agentPath(Number(v), route.tab)); }}>
            <SelectTrigger aria-label="에이전트 바꾸기" className="w-full bg-background"><SelectValue>{current?.name ?? "에이전트"}</SelectValue></SelectTrigger>
            <SelectContent>{agents.map((a) => <SelectItem key={a.id} value={String(a.id)}>{a.name}</SelectItem>)}</SelectContent>
          </Select>
        </SidebarGroupContent>
      </SidebarGroup>
      {AGENT_MENU.map((g, i) => (
        <SidebarGroup key={i} className="py-1">
          {g.group && <SidebarGroupLabel>{g.group}</SidebarGroupLabel>}
          <SidebarGroupContent><SidebarMenu aria-label={g.group ? `에이전트 메뉴: ${g.group}` : "에이전트 메뉴"}>
            {g.items.map((it) => <NavItem key={it.tab} to={agentPath(route.agentId, it.tab)} label={it.label} Icon={TAB_ICON[it.tab]} active={route.tab === it.tab} />)}
          </SidebarMenu></SidebarGroupContent>
        </SidebarGroup>
      ))}
    </>
  );
}

export function Shell({ me, route, children }: { me: Me; route: Route; children: ReactNode }) {
  const brand = me.orgName || APP_LABEL;
  const name = me.user.name || me.user.email;
  return (
    <SidebarProvider>
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:m-2 focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-primary-foreground">본문으로 건너뛰기</a>
      <Sidebar>
        <SidebarHeader><div className="px-2 py-1.5"><Brand name={brand} /></div></SidebarHeader>
        <SidebarContent>
          {route.page === "agent" ? <AgentNav route={route} /> : <OrgNav route={route} />}
        </SidebarContent>
        <SidebarFooter>
          <div className="flex items-center gap-2 px-2">
            <Avatar size="sm"><AvatarFallback>{String(name ?? "?").slice(0, 1)}</AvatarFallback></Avatar>
            <b className="min-w-0 flex-1 truncate text-sm">{name}</b><span className="text-xs text-muted-foreground">관리자</span>
          </div>
          <Separator />
          <div className="flex items-center justify-between"><ThemeMenu /><Button variant="ghost" size="sm" onClick={() => void signOut()}><LogOut aria-hidden="true" />로그아웃</Button></div>
        </SidebarFooter>
      </Sidebar>
      <SidebarInset id="main" className="min-w-0">
        <header className="flex h-12 items-center gap-2 border-b px-3 md:hidden"><SidebarTrigger aria-label="메뉴 열기" /><div className="min-w-0 flex-1"><Brand name={brand} /></div></header>
        {me.aiPausedReason === "credit" && <div className="px-4 pt-4 md:px-8"><Note tone="danger" role="alert">AI 크레딧이 부족해 답변이 멈췄습니다. 크레딧을 추가하면 다음 답이 성공할 때 이 알림이 사라집니다.</Note></div>}
        {children}
      </SidebarInset>
    </SidebarProvider>
  );
}

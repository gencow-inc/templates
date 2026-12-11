/** 에이전트 틀의 화면: 에이전트를 읽고 탭의 화면을 고른다. 하루 한도 알림을 함께 보인다 */
import { useEffect, useState, type ReactNode } from "react";
import { POLL_INGEST_MS } from "../../../gencow/constants";
import { A, EmptyState, ErrorNote, LINK, LinkButton, Loading, Note, PAGE_NARROW } from "../components/ui";
import { useRead } from "../lib/hooks";
import { fmtNum } from "../lib/format";
import { PATHS, agentPath, type AgentTab } from "../routes";
import type { AgentInfo } from "../lib/types";
import type { Me } from "../lib/me";
import { Playground } from "./agent/Playground";
import { Sources } from "./agent/Sources";
import { Guardrails } from "./agent/Guardrails";
import { Conversations } from "./agent/Conversations";
import { Analytics } from "./agent/Analytics";
import { Settings } from "./agent/Settings";

export function AgentPage({ me, agentId, tab, loc }: { me: Me; agentId: number; tab: AgentTab; loc: string }) {
  // 자료를 읽는 동안만 다시 읽는다
  const [training, setTraining] = useState(false);
  const { data, error } = useRead<AgentInfo>("agent_get", { agentId }, { pollMs: training ? POLL_INGEST_MS : null });
  useEffect(() => { setTraining(data?.learning.status === "training"); }, [data?.learning.status]);

  if (error?.code === "NOT_FOUND") return <div className={PAGE_NARROW}><EmptyState title="없는 에이전트입니다" action={<LinkButton to={PATHS.agents}>에이전트 목록</LinkButton>}>지워졌거나 주소가 잘못됐습니다.</EmptyState></div>;
  if (!data) return <div className={PAGE_NARROW}>{error ? <ErrorNote error={error} /> : <Loading />}</div>;

  const props = { me, agent: data, loc };
  const pages: Record<AgentTab, ReactNode> = {
    playground: <Playground agent={data} />, sources: <Sources {...props} />, guardrails: <Guardrails agent={data} />, conversations: <Conversations agent={data} loc={loc} />,
    analytics: <Analytics agent={data} loc={loc} />, settings: <Settings agent={data} />,
  };
  const { agentDaily, agentToday, appDaily } = data.limits;
  const reached = agentDaily !== null && agentToday >= agentDaily;
  // 플레이그라운드에는 미리보기 옆에 한도 입력칸이 따로 있다
  const unset = appDaily === null && tab !== "playground";
  return (
    <>
      {(reached || unset || error) && (
        <div className="flex flex-col gap-2 px-4 pt-4 md:px-8">
          <ErrorNote error={error} />
          {reached && <Note tone="danger" role="alert">오늘 이 에이전트의 답변 한도에 닿았습니다({fmtNum(agentToday)} / {fmtNum(agentDaily)}). 검색 화면에는 한도 문구가 보입니다. <A to={agentPath(agentId, "guardrails")} className={LINK}>가드레일에서 한도 보기</A></Note>}
          {unset && <Note tone="warning" role="status">앱 전체의 하루 답변 한도가 정해지지 않아 AI를 부르지 않습니다. <A to={PATHS.settings} className={LINK}>설정에서 정하기</A></Note>}
        </div>
      )}
      {pages[tab]}
    </>
  );
}

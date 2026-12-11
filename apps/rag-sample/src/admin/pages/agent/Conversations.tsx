/**
 * 대화: 목록, 대화, 오른쪽 패널(상세 / 답 고치기). 고른 대화와 패널은 주소에 둔다.
 * 넓은 화면(xl)은 세 칸, 중간은 목록 + 한 칸, 좁은 화면은 한 칸씩 본다.
 */
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { AgentBadge, EmptyState, ErrorNote, H1, Loading, SMALL } from "../../components/ui";
import { ConversationList } from "../../components/conversations/ConversationList";
import { Thread } from "../../components/conversations/Thread";
import { DetailPanel } from "../../components/conversations/DetailPanel";
import { RevisePanel } from "../../components/conversations/RevisePanel";
import type { ConversationDetail } from "../../components/conversations/types";
import { query, setQuery, useRead } from "../../lib/hooks";
import type { AgentInfo } from "../../lib/types";

const PANE = "min-w-0 md:h-full md:overflow-y-auto";

export function Conversations({ agent, loc }: { agent: AgentInfo; loc: string }) {
  const q = query(loc), agentId = agent.id;
  const id = /^[1-9]\d{0,8}$/.test(q.get("id") ?? "") ? Number(q.get("id")) : null;
  const panel = id ? q.get("panel") : null;
  const { data, error } = useRead<ConversationDetail>("conversation_get", { agentId, conversationId: id }, { skip: !id });
  const conversation = id && data?.id === id ? data : undefined;
  const revising = panel === "revise" ? conversation?.messages.find((m) => m.id === Number(q.get("msg")) && m.role === "assistant") : undefined;

  return (
    <div className="flex flex-col md:h-dvh">
      <div className="flex flex-wrap items-center gap-2 border-b bg-card px-3 py-3 md:px-4">
        <h1 className={H1}>대화</h1><AgentBadge status={agent.status} /><span className={SMALL}>보관 기간 안의 대화만 있습니다.</span>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] md:grid-cols-[18rem_minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)] xl:grid-cols-[19rem_minmax(0,1fr)_22rem]">
        <div className={cn(PANE, "md:border-r", id && "max-md:hidden")}><ConversationList agentId={agentId} loc={loc} selectedId={id} /></div>
        <div className={cn(PANE, !id && "max-md:hidden", panel && conversation && "max-xl:hidden")}>
          {!id && <div className="p-4"><EmptyState title="대화를 고르세요">목록에서 대화를 고르면 글과 근거를 봅니다.</EmptyState></div>}
          {id && !conversation && (error
            ? <div className="flex flex-col gap-2 p-3"><ErrorNote error={error.code === "NOT_FOUND" ? "없는 대화입니다. 지워졌을 수 있습니다." : error} /><Button variant="outline" className="self-start" onClick={() => setQuery({ id: null, panel: null, msg: null })}>목록으로</Button></div>
            : <Loading className="p-3" />)}
          {conversation && <Thread key={conversation.id} agentId={agentId} conversation={conversation} revising={revising?.id ?? null} />}
        </div>
        <aside aria-label={revising ? "답 고치기" : "대화 상세"} className={cn(PANE, "bg-card xl:border-l", (!panel || !conversation) && "max-xl:hidden")}>
          {conversation && (
            <>
              {panel && <Button variant="ghost" size="sm" className="m-2 mb-0 xl:hidden" onClick={() => setQuery({ panel: null, msg: null }, false)}>‹ 대화로 돌아가기</Button>}
              {revising
                ? <RevisePanel key={revising.id} agentId={agentId} conversation={conversation} message={revising} />
                : <DetailPanel conversation={conversation} />}
              {revising && <div className="hidden px-3 pb-3 xl:block"><Button variant="link" size="sm" className="h-auto p-0" onClick={() => setQuery({ panel: null, msg: null }, false)}>상세 보기</Button></div>}
            </>
          )}
        </aside>
      </div>
    </div>
  );
}

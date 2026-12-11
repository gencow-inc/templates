/** 에이전트 멈춤과 다시 켜기(바로 적용). 멈춤은 확인을 한 번 받는다. 가드레일과 설정이 같이 쓴다 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { FormDialog, SMALL, toast, useBusy } from "./ui";
import { Section } from "./forms";
import { useAct } from "../lib/hooks";
import type { AgentInfo } from "../lib/types";

export function PauseSection({ agent }: { agent: AgentInfo }) {
  const act = useAct();
  const [open, setOpen] = useState(false);
  const [busy, wrap] = useBusy();
  const paused = agent.status === "paused", never = !agent.publishedConfig;
  return (
    <Section title="에이전트 멈춤" description="멈추면 검색 화면의 목록에서 빠지고 질문을 받지 않습니다. 저장하면 바로 적용합니다.">
      {never ? <p className={SMALL}>아직 게시하지 않아 검색 화면에 나오지 않습니다. 게시한 뒤에 멈출 수 있습니다.</p>
        : paused ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-medium">지금 멈춘 상태입니다.</p>
            <Button disabled={busy} onClick={() => void wrap(() => act("agent_set_paused", { agentId: agent.id, paused: false }), "다시 켰습니다.")}>다시 켜기 (바로 적용)</Button>
          </div>
        ) : <Button variant={"danger" as any} className="self-start" onClick={() => setOpen(true)}>지금 멈추기</Button>}
      <FormDialog open={open} onOpenChange={setOpen} title="에이전트를 멈출까요?" submitLabel="멈추기 (바로 적용)" danger
        description="검색 화면에서 바로 사라집니다. 자료와 대화는 남고, 언제든 다시 켤 수 있습니다."
        onSubmit={async () => { await act("agent_set_paused", { agentId: agent.id, paused: true }); toast("멈췄습니다."); }} />
    </Section>
  );
}

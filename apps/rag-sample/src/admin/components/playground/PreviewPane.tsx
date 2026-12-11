/** 미리보기: 저장한 초안 설정으로 묻고 답을 확인한다. 질문과 답의 모양은 랜딩과 같다(components/chat/) */
import { useEffect } from "react";
import { useStore } from "zustand";
import { RotateCcw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Composer } from "@/components/chat/Composer";
import { Messages } from "@/components/chat/Messages";
import type { UiMessage } from "../../../shared/chat-controller";
import { Loading, SMALL, toast } from "../ui";
import { errText, useAct, useCall } from "../../lib/hooks";
import { previewChat, setPreviewEnv, type PreviewHistory } from "../../preview-transport";
import { usePreviewStore } from "../../stores/previewStore";
import type { AgentInfo } from "../../lib/types";
import { LimitSetup } from "./LimitSetup";
import { EvidenceSheet } from "./EvidenceSheet";

/** 대화 기록을 한 번 불러온 저장소 */
const loaded = new WeakSet<object>();

export function PreviewPane({ agent }: { agent: AgentInfo }) {
  const act = useAct(), call = useCall();
  setPreviewEnv({ act, call });
  const store = previewChat(agent.id);
  const evidenceFor = usePreviewStore((s) => s.evidenceFor), set = usePreviewStore((s) => s.set);
  const conversationId = useStore(store, (s) => s.conversationId), loading = useStore(store, (s) => s.loading), empty = useStore(store, (s) => !s.messages.length && !s.error);

  useEffect(() => {
    const ask = usePreviewStore.getState().pendingAsk;
    if (ask?.agentId === agent.id) {
      // "저장하고 다시 물어보기": 새 대화에서 그 질문을 보낸다
      set({ pendingAsk: null }); loaded.add(store);
      store.getState().restart();
      void store.getState().send(ask.text);
    } else if (!loaded.has(store)) { loaded.add(store); if (!store.getState().pending) void store.getState().load(); }
    return () => set({ evidenceFor: null });
  }, [store]);

  const showEvidence = async (m: UiMessage) => {
    try {
      // 방금 받은 답에는 글 번호가 없어 기록에서 순번으로 찾는다
      let id = (m as UiMessage & { messageId?: number }).messageId;
      if (!id) id = (await call<PreviewHistory>("preview_history", { agentId: agent.id })).messages.find((x) => x.seq === m.seq && x.role === "assistant")?.messageId;
      if (id) set({ evidenceFor: id }); else toast.error("이 답의 근거를 찾지 못했습니다.");
    } catch (e) { toast.error(errText(e)); }
  };

  return (
    <div className="flex flex-col gap-3 p-3 md:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2"><h2 className="text-base font-semibold">미리보기</h2><Badge variant="info">초안 설정</Badge></div>
        <Button variant="outline" size="sm" onClick={() => { store.getState().restart(); set({ evidenceFor: null }); }}><RotateCcw aria-hidden="true" />대화 지우기</Button>
      </div>
      {agent.limits.appDaily === null && <LimitSetup />}
      <div className="flex h-[min(44rem,calc(100dvh-11rem))] min-h-80 flex-col rounded-xl border bg-background">
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {loading && empty && <Loading />}
          {!loading && empty && <p className="grid h-full place-items-center text-center text-sm text-muted-foreground">질문을 보내 답을 시험해 보세요.</p>}
          <Messages store={store} tools={(m) => <Button variant="ghost" size="xs" onClick={() => void showEvidence(m)}>답의 근거 보기</Button>} />
        </div>
        <div className="p-3 pt-0"><Composer store={store} maxChars={agent.limits.maxMessageChars} placeholder="질문을 입력하세요" disabled={loading} /></div>
      </div>
      <p className={SMALL}>미리보기 대화는 관리자마다 따로이고, 답은 하루 답변 한도에 셉니다. 연속 질문 제한과 차단은 적용하지 않습니다.</p>
      <EvidenceSheet agentId={agent.id} messageId={evidenceFor} conversationId={conversationId} onClose={() => set({ evidenceFor: null })} />
    </div>
  );
}

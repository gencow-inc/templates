/** 미리보기의 대화 상태. 에이전트마다 하나이고 브라우저에 저장하지 않는다 */
import { create } from "zustand";
import type { StoreApi } from "zustand/vanilla";
import type { ChatState } from "../../shared/chat-controller";
import { registerReset } from "./reset";

type Data = {
  chats: Map<number, StoreApi<ChatState>>;
  /** 근거 패널에 보이는 답 */
  evidenceFor: number | null;
  /** 다른 화면("저장하고 다시 물어보기")이 미리보기에 맡긴 질문 */
  pendingAsk: { agentId: number; text: string } | null;
};
const initial = (): Data => ({ chats: new Map(), evidenceFor: null, pendingAsk: null });
export const usePreviewStore = create<Data & { set(next: Partial<Omit<Data, "chats">>): void }>()((set) => ({ ...initial(), set: (next) => set(next) }));
// 로그아웃 뒤에는 서버를 부르지 않는다(받던 답만 멈추고 버린다)
registerReset(() => { usePreviewStore.getState().chats.forEach((c) => c.getState().stop()); usePreviewStore.setState(initial()); });

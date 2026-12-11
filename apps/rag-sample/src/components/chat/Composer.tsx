/** 질문 입력. Enter로 보내고 Shift+Enter로 줄을 바꾼다. 답을 받는 동안에는 멈추기 단추가 된다 */
import { useEffect, useRef } from "react";
import { useStore } from "zustand";
import type { StoreApi } from "zustand/vanilla";
import { ArrowUp, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ChatState } from "../../shared/chat-controller";

export function Composer({ store, maxChars, placeholder, disabled }: { store: StoreApi<ChatState>; maxChars: number; placeholder: string; disabled?: boolean }) {
  const draft = useStore(store, (s) => s.draft), busy = useStore(store, (s) => !!s.pending);
  const input = useRef<HTMLTextAreaElement>(null);
  const over = [...draft.trim()].length - maxChars, ready = !!draft.trim() && over <= 0 && !busy && !disabled;
  const submit = () => { if (ready) void store.getState().send(draft); };
  useEffect(() => { input.current?.focus({ preventScroll: true }); }, []);
  return (
    <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="flex flex-col rounded-2xl border border-input bg-card p-2 focus-within:ring-3 focus-within:ring-ring/50">
      <div className="flex items-end gap-2">
        <textarea ref={input} rows={1} aria-label="질문" placeholder={placeholder} value={draft} aria-invalid={over > 0}
          className="field-sizing-content max-h-48 min-h-9 min-w-0 flex-1 resize-none bg-transparent px-2 py-1.5 outline-none placeholder:text-muted-foreground"
          onChange={(e) => store.getState().setDraft(e.target.value)}
          // 한글 조합 중의 Enter는 글자를 확정하는 키다
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); submit(); } }} />
        {busy
          ? <Button type="button" size="icon" variant="outline" className="rounded-full" aria-label="멈추기" onClick={() => store.getState().stop()}><Square aria-hidden="true" /></Button>
          : <Button type="submit" size="icon" className="rounded-full" aria-label="보내기" disabled={!ready}><ArrowUp aria-hidden="true" /></Button>}
      </div>
      {over > 0 && <p role="alert" className="px-2 text-xs text-danger">{over.toLocaleString("ko-KR")}자 넘었습니다. {maxChars.toLocaleString("ko-KR")}자까지 보낼 수 있습니다.</p>}
    </form>
  );
}

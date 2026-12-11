/** 질문과 답의 목록. 랜딩과 플레이그라운드의 미리보기가 같이 쓴다 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import type { StoreApi } from "zustand/vanilla";
import { Check, Copy, ThumbsDown, ThumbsUp } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { AnswerText } from "@/lib/answer-text";
import { stripCites } from "@/lib/md";
import type { ChatState, UiMessage } from "../../shared/chat-controller";

const MD = "flex flex-col gap-2 break-words leading-relaxed [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5";
const Wait = ({ children }: { children: ReactNode }) => <span role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner role="presentation" aria-label={undefined} aria-hidden="true" />{children}</span>;

export function Messages({ store, feedback, tools, onSource }: { store: StoreApi<ChatState>; /** 도움 평가 단추를 보인다 */ feedback?: boolean; /** 답마다 붙이는 단추 */ tools?: (m: UiMessage) => ReactNode; /** 출처를 누르면 부른다. 주면 출처가 단추가 된다 */ onSource?: (m: UiMessage, no: number) => void }) {
  const s = useStore(store);
  const end = useRef<HTMLDivElement>(null), count = s.messages.length;
  // 새 글이 생기면 끝으로 내린다. 받는 동안에는 움직이지 않아 앞을 읽을 수 있다
  useEffect(() => { if (count) end.current?.scrollIntoView({ block: "nearest" }); }, [count, !!s.pending]);
  if (!count && !s.error && !s.info) return null;
  return (
    <div className="flex flex-col gap-6">
      {s.info && <p role="status" className="text-center text-xs text-muted-foreground">{s.info}</p>}
      {s.messages.map((m) => m.role === "visitor"
        ? <div key={m.key} className="max-w-[85%] self-end rounded-2xl bg-secondary px-4 py-2 break-words whitespace-pre-wrap text-secondary-foreground">{m.content}{m.failed && <span className="mt-1 block text-xs text-danger">답을 받지 못했습니다</span>}</div>
        : <Answer key={m.key} m={m} busy={!!s.pending} continuing={s.pending?.continueSeq === m.seq ? s.pending.text : null}
            onContinue={() => void s.continueAnswer(m.seq)} onFeedback={feedback ? (v) => void s.feedback(m.seq, v) : undefined} tools={tools?.(m)} onSource={onSource ? (no) => onSource(m, no) : undefined} />)}
      {s.pending && !s.pending.continueSeq && (s.pending.text
        ? <div className={MD} aria-busy="true"><AnswerText text={s.pending.text} streaming /></div>
        : <Wait>{s.pending.stage === "searching" ? "자료에서 찾는 중…" : "답을 쓰는 중…"}</Wait>)}
      {s.error && (
        <Alert variant={"danger" as any} role="alert"><AlertDescription className="flex flex-wrap items-center justify-between gap-2">
          <span>{s.error.message}</span>
          {s.error.retry && <Button size="sm" variant="outline" onClick={() => void s.send(s.error!.retry!.text, s.error!.retry!.turnKey)}>다시 시도</Button>}
        </AlertDescription></Alert>
      )}
      <div ref={end} className="scroll-mb-48" />
      <div aria-live="polite" className="sr-only">{stripCites(s.announce)}</div>
    </div>
  );
}

function Answer({ m, busy, continuing, onContinue, onFeedback, tools, onSource }: { onSource?: (no: number) => void; m: UiMessage; busy: boolean; /** 이어 쓰는 중이면 받고 있는 글 */ continuing: string | null; onContinue: () => void; onFeedback?: (v: "up" | "down" | null) => void; tools?: ReactNode }) {
  const stopped = m.state === "stopped", saved = !m.local && m.seq > 0;
  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      {m.content && <div className={MD}><AnswerText text={m.content} cite={stopped ? undefined : (no, k) => <sup key={k} className="ml-0.5 text-[0.7em] text-muted-foreground">[{no}]</sup>} /></div>}
      {stopped && <p className="text-xs text-muted-foreground">멈춘 답입니다.</p>}
      {continuing !== null && (continuing ? <div className={MD} aria-busy="true"><AnswerText text={continuing} streaming /></div> : <Wait>이어서 쓰는 중…</Wait>)}
      {m.truncated && continuing === null && <Button variant="outline" size="sm" disabled={busy} onClick={onContinue}>이어서 보기</Button>}
      {!!m.sources?.length && (
        <ul aria-label="출처" className="flex max-w-full flex-wrap gap-1.5 text-xs">
          {m.sources.map((x) => (
            <li key={x.no} className="max-w-full truncate rounded-md border bg-card px-2 py-1">
              <span className="mr-1 text-muted-foreground tabular-nums">{x.no}</span>
              {onSource && saved
                ? <button type="button" className="max-w-full truncate rounded-xs underline-offset-2 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50" aria-label={`출처 ${x.no} 근거 보기: ${x.title}`} onClick={() => onSource(x.no)}>{x.title}</button>
                : x.url ? <a href={x.url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">{x.title}</a> : x.title}
            </li>
          ))}
        </ul>
      )}
      {saved && (
        <div className="flex flex-wrap items-center gap-0.5 text-muted-foreground">
          <CopyAnswer text={m.content} />
          {onFeedback && (["up", "down"] as const).map((v) => (
            <Button key={v} variant="ghost" size="icon-xs" aria-pressed={m.feedback === v} aria-label={v === "up" ? "도움이 됐어요" : "도움이 안 됐어요"} className="aria-pressed:bg-muted aria-pressed:text-foreground" onClick={() => onFeedback(m.feedback === v ? null : v)}>
              {v === "up" ? <ThumbsUp aria-hidden="true" /> : <ThumbsDown aria-hidden="true" />}
            </Button>
          ))}
          {tools}
        </div>
      )}
    </div>
  );
}

function CopyAnswer({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  if (!navigator.clipboard) return null;
  return (
    <>
      <Button variant="ghost" size="icon-xs" aria-label="답 복사" onClick={() => void navigator.clipboard.writeText(stripCites(text)).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }, () => {})}>{done ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}</Button>
      {done && <span role="status" className="sr-only">복사했습니다</span>}
    </>
  );
}

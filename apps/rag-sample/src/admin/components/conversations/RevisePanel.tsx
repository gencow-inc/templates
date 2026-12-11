/** 답 고치기: 맞는 답을 Q&A 자료로 저장한다. "저장하고 다시 물어보기"는 읽기가 끝난 뒤 미리보기에 그 질문을 보낸다 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { POLL_INGEST_MS, TITLE_MAX } from "../../../../gencow/constants";
import { ErrorNote, H2, Loading, Note, SMALL, toast } from "../ui";
import { QuestionList } from "../sources/SourceEditors";
import { errText, go, setQuery, useAct, useCall, useRead } from "../../lib/hooks";
import { usePreviewStore } from "../../stores/previewStore";
import { agentPath } from "../../routes";
import type { SourceDetail } from "../../lib/types";
import type { ConversationDetail, ThreadMessage } from "./types";

/** 읽기를 기다리는 가장 긴 횟수(3초 간격으로 약 5분) */
const WAIT_TRIES = 100;
type Initial = { title: string; questions: string[]; answer: string };
const close = () => setQuery({ panel: null, msg: null }, false);

export function RevisePanel({ agentId, conversation, message }: { agentId: number; conversation: ConversationDetail; message: ThreadMessage }) {
  // 처음 열 때 이미 고친 답이면 같은 자료를 연다. 저장한 뒤에 칸을 다시 채우지 않는다
  const [existing] = useState(message.revisedSourceId);
  const question = [...conversation.messages].reverse().find((m) => m.role === "visitor" && m.seq < message.seq)?.content ?? "";
  return (
    <div className="flex min-w-0 flex-col gap-3 p-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className={H2}>답 고치기</h2>
        <Button variant="ghost" size="icon-sm" aria-label="답 고치기 닫기" onClick={close}><X aria-hidden="true" /></Button>
      </div>
      <Field>
        <FieldLabel htmlFor="revise-original">원래 답 (읽기 전용)</FieldLabel>
        <Textarea id="revise-original" readOnly rows={3} className="max-h-40 bg-muted" value={message.content || "(저장한 답이 없습니다)"} />
      </Field>
      {existing
        ? <ExistingForm agentId={agentId} sourceId={existing} messageId={message.id} />
        : <ReviseForm agentId={agentId} messageId={message.id} initial={{ title: [...(question || conversation.title)].slice(0, TITLE_MAX).join(""), questions: [question], answer: "" }} />}
    </div>
  );
}

function ExistingForm({ agentId, sourceId, messageId }: { agentId: number; sourceId: number; messageId: number }) {
  const { data, error } = useRead<SourceDetail>("source_get", { agentId, sourceId });
  const [first, setFirst] = useState<Initial | null>(null);
  if (data && !first) setFirst({ title: data.title, questions: data.edit?.questions ?? [""], answer: data.edit?.answer ?? "" });
  if (!first) return error ? <ErrorNote error={error} /> : <Loading />;
  return (
    <>
      <p className={SMALL}>이미 고친 답입니다. 저장하면 같은 Q&A 자료를 고칩니다.</p>
      <ReviseForm agentId={agentId} messageId={messageId} initial={first} />
    </>
  );
}

function ReviseForm({ agentId, messageId, initial }: { agentId: number; messageId: number; initial: Initial }) {
  const act = useAct(), call = useCall();
  const [title, setTitle] = useState(initial.title), [questions, setQuestions] = useState(initial.questions.length ? initial.questions : [""]), [answer, setAnswer] = useState(initial.answer);
  const [busy, setBusy] = useState<"save" | "ask" | null>(null), [error, setError] = useState<string | null>(null), [waiting, setWaiting] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const filled = questions.map((x) => x.trim()).filter(Boolean);
  const ready = !!title.trim() && filled.length > 0 && !!answer.trim();

  const waitReady = async (sourceId: number) => {
    for (let i = 0; i < WAIT_TRIES; i++) {
      const s = await call<SourceDetail>("source_get", { agentId, sourceId });
      if (!alive.current) return false;
      if (s.status === "ready") return true;
      if (s.status === "failed" || s.status === "partial") throw new Error(`저장했지만 읽지 못했습니다. ${s.errorText ?? ""}`);
      await new Promise((r) => setTimeout(r, POLL_INGEST_MS));
      if (!alive.current) return false;
    }
    throw new Error("저장했지만 아직 읽는 중입니다. 자료 화면에서 상태를 확인한 뒤 플레이그라운드에서 물어보세요.");
  };
  const save = async (ask: boolean) => {
    if (!ready || busy) return;
    setBusy(ask ? "ask" : "save"); setError(null);
    try {
      const r = await act<{ sourceId: number }>("message_revise", { agentId, messageId, title, questions: filled, answer });
      toast("Q&A 자료로 저장했습니다.");
      if (ask) {
        setWaiting(true);
        if (!(await waitReady(r.sourceId))) return;
        usePreviewStore.getState().set({ pendingAsk: { agentId, text: filled[0] } });
        go(agentPath(agentId));
      }
    } catch (e) { if (alive.current) setError(errText(e)); else toast.error(errText(e)); }
    finally { if (alive.current) { setBusy(null); setWaiting(false); } }
  };
  return (
    <form className="flex flex-col gap-3" onSubmit={(e: FormEvent) => { e.preventDefault(); void save(false); }}>
      <QuestionList questions={questions} onChange={setQuestions} />
      <Field><FieldLabel htmlFor="revise-answer">맞는 답</FieldLabel><Textarea id="revise-answer" required rows={6} className="max-h-96" value={answer} onChange={(e) => setAnswer(e.target.value)} /></Field>
      <Field><FieldLabel htmlFor="revise-title">제목</FieldLabel><Input id="revise-title" required maxLength={TITLE_MAX} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
      <Note tone="warning">저장한 답은 다른 사람에게도 쓰일 수 있습니다. 이름, 연락처, 주문 번호는 지우세요.</Note>
      <FieldDescription>Q&A 자료로 저장합니다. 읽기가 끝나면 게시하지 않아도 검색 화면의 답에 반영됩니다. 같은 문장이 그대로 나온다고 보장하지 않으며, 반영까지의 시간은 약속하지 않습니다. "다시 물어보기"는 AI를 부르고 하루 한도에 셉니다.</FieldDescription>
      <ErrorNote error={error} />
      {waiting && <div role="status" className="flex items-center gap-2 text-sm"><Spinner role="presentation" aria-label={undefined} aria-hidden="true" />읽기가 끝나기를 기다리는 중입니다. 끝나면 플레이그라운드에서 물어봅니다.</div>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!ready || !!busy}>{busy === "save" ? "저장하는 중…" : "저장"}</Button>
        <Button type="button" variant="outline" disabled={!ready || !!busy} onClick={() => void save(true)}>저장하고 다시 물어보기</Button>
      </div>
    </form>
  );
}

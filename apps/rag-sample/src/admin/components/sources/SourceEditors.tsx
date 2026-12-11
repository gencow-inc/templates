/** 글과 Q&A의 입력 칸. 새로 넣기와 고치기가 같이 쓴다 */
import { useId, useState, type FormEvent } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { MAX_EXTRACT_CHARS, QA_MAX_QUESTIONS, QA_QUESTION_MAX, TITLE_MAX } from "../../../../gencow/constants";
import { ErrorNote, SMALL, toast } from "../ui";
import { Counter, charCount } from "../forms";
import { errText, useAct } from "../../lib/hooks";

type Common = { agentId: number; disabled?: boolean; disabledReason?: string; onSaved?: (sourceId: number) => void };

export function TextSourceForm({ agentId, source, disabled, disabledReason, onSaved }: Common & { source?: { id: number; title: string; body: string } }) {
  const act = useAct(), id = useId();
  const [title, setTitle] = useState(source?.title ?? ""), [body, setBody] = useState(source?.body ?? "");
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); if (busy || disabled) return;
    setBusy(true); setError(null);
    try {
      const r = await act<{ sourceId: number }>("source_save_text", { agentId, sourceId: source?.id, title, body });
      toast("저장했습니다. 읽기를 시작합니다.");
      if (!source) { setTitle(""); setBody(""); }
      onSaved?.(r.sourceId);
    } catch (err) { setError(errText(err)); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <Field><FieldLabel htmlFor={`${id}-t`}>제목</FieldLabel><Input id={`${id}-t`} required maxLength={TITLE_MAX} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
      <Field>
        <FieldLabel htmlFor={`${id}-b`}>본문</FieldLabel>
        <Textarea id={`${id}-b`} required rows={8} className="max-h-96" value={body} onChange={(e) => setBody(e.target.value)} />
        <FieldDescription># 으로 시작하는 줄은 섹션의 경계가 됩니다. 그 밖의 기호는 글자로 읽습니다.</FieldDescription>
        <Counter used={body.length} max={MAX_EXTRACT_CHARS} />
      </Field>
      <ErrorNote error={error} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={busy || disabled || !title.trim() || !body.trim() || body.length > MAX_EXTRACT_CHARS}>{source ? "저장하고 다시 읽기" : "읽기 시작"}</Button>
        {disabled && disabledReason && <span className={SMALL}>{disabledReason}</span>}
      </div>
    </form>
  );
}

export function QaSourceForm({ agentId, source, disabled, disabledReason, onSaved }: Common & { source?: { id: number; title: string; questions: string[]; answer: string } }) {
  const act = useAct(), id = useId();
  const [title, setTitle] = useState(source?.title ?? ""), [questions, setQuestions] = useState<string[]>(source?.questions.length ? source.questions : [""]), [answer, setAnswer] = useState(source?.answer ?? "");
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const filled = questions.map((q) => q.trim()).filter(Boolean);
  const finalTitle = title.trim() || [...(filled[0] ?? "")].slice(0, TITLE_MAX).join("");
  const submit = async (e: FormEvent) => {
    e.preventDefault(); if (busy || disabled) return;
    setBusy(true); setError(null);
    try {
      const r = await act<{ sourceId: number }>("source_save_qa", { agentId, sourceId: source?.id, title: finalTitle, questions: filled, answer });
      toast("저장했습니다. 읽기를 시작합니다.");
      if (!source) { setTitle(""); setQuestions([""]); setAnswer(""); }
      onSaved?.(r.sourceId);
    } catch (err) { setError(errText(err)); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <QuestionList questions={questions} onChange={setQuestions} />
      <Field><FieldLabel htmlFor={`${id}-a`}>답</FieldLabel><Textarea id={`${id}-a`} required rows={5} className="max-h-96" value={answer} onChange={(e) => setAnswer(e.target.value)} /></Field>
      <Field><FieldLabel htmlFor={`${id}-t`}>제목 (비우면 첫 질문)</FieldLabel><Input id={`${id}-t`} maxLength={TITLE_MAX} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
      <ErrorNote error={error} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={busy || disabled || !filled.length || !answer.trim()}>{source ? "저장하고 다시 읽기" : "읽기 시작"}</Button>
        {disabled && disabledReason && <span className={SMALL}>{disabledReason}</span>}
      </div>
    </form>
  );
}

/** 질문의 여러 표현 */
export function QuestionList({ questions, onChange }: { questions: string[]; onChange: (q: string[]) => void }) {
  const id = useId();
  const tooLong = questions.some((q) => charCount(q) > QA_QUESTION_MAX);
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium">질문 (여러 표현을 넣을 수 있습니다)</legend>
      {questions.map((q, i) => (
        <div key={i} className="flex gap-1.5">
          <Input id={`${id}-${i}`} aria-label={`질문 표현 ${i + 1}`} required={i === 0} maxLength={QA_QUESTION_MAX} value={q} onChange={(e) => onChange(questions.map((x, j) => (j === i ? e.target.value : x)))} />
          {questions.length > 1 && <Button type="button" variant="ghost" size="icon" aria-label={`질문 표현 ${i + 1} 지우기`} onClick={() => onChange(questions.filter((_, j) => j !== i))}><X aria-hidden="true" /></Button>}
        </div>
      ))}
      <Button type="button" variant="outline" size="sm" className="self-start" disabled={questions.length >= QA_MAX_QUESTIONS} onClick={() => onChange([...questions, ""])}><Plus aria-hidden="true" />다른 표현 추가</Button>
      {tooLong && <p role="alert" className="text-xs text-danger">질문 하나는 {QA_QUESTION_MAX.toLocaleString("ko-KR")}자까지입니다.</p>}
    </fieldset>
  );
}

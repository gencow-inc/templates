/** 자료의 대화상자: 읽은 글 보기, 고치기(글·Q&A), 이름 바꾸기, 새로 넣기 */
import { useState, type ReactNode } from "react";
import { EvidenceText } from "@/lib/evidence-text";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { TITLE_MAX } from "../../../../gencow/constants";
import { ErrorNote, FormDialog, Loading, Note, SMALL, toast } from "../ui";
import { useAct, useRead } from "../../lib/hooks";
import { fmtNum, fmtTime } from "../../lib/format";
import type { SourceDetail } from "../../lib/types";
import { APPLY_NOW_NOTE, PUBLIC_WARNING, SourceStatusBadge, TYPE_LABEL, isBusySource, missingNotes } from "./status";
import { QaSourceForm, TextSourceForm } from "./SourceEditors";
import { FileUploader } from "./FileUploader";
import { readableTitle } from "./web";

export function SheetLikeDialog({ title, description, onClose, children }: { title: string; description?: ReactNode; onClose: () => void; children: ReactNode }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader className="min-w-0"><DialogTitle className="pr-8 leading-snug wrap-anywhere">{title}</DialogTitle>{description && <DialogDescription>{description}</DialogDescription>}</DialogHeader>
        <div className="flex min-w-0 flex-col gap-3">{children}</div>
      </DialogContent>
    </Dialog>
  );
}

const ADD_TITLE = { file: "파일 넣기", text: "글 넣기", qa: "Q&A 넣기" };
export function AddSourceDialog({ agentId, kind, onClose }: { agentId: number; kind: "file" | "text" | "qa"; onClose: () => void }) {
  return (
    <SheetLikeDialog title={ADD_TITLE[kind]} description={APPLY_NOW_NOTE} onClose={onClose}>
      <Note tone="warning">{PUBLIC_WARNING}</Note>
      {kind === "file" && <FileUploader agentId={agentId} onClose={onClose} />}
      {kind === "text" && <TextSourceForm agentId={agentId} onSaved={onClose} />}
      {kind === "qa" && <QaSourceForm agentId={agentId} onSaved={onClose} />}
    </SheetLikeDialog>
  );
}

export function ViewSourceDialog({ agentId, sourceId, onClose }: { agentId: number; sourceId: number; onClose: () => void }) {
  const { data, error } = useRead<SourceDetail>("source_get", { agentId, sourceId });
  return (
    <SheetLikeDialog title={data?.title ?? "읽은 글"} description={data ? `${TYPE_LABEL[data.type]} · 넣은 때 ${fmtTime(data.createdAt)} · 고친 때 ${fmtTime(data.updatedAt)}` : undefined} onClose={onClose}>
      <ErrorNote error={error} />
      {!data && !error && <Loading />}
      {data && (
        <>
          <div className="flex flex-wrap items-center gap-2"><SourceStatusBadge status={data.status} />{!data.enabled && <span className={SMALL}>꺼짐(검색에서 빠짐)</span>}{data.errorText && <span className="text-xs text-danger">{data.errorText}</span>}</div>
          {data.type === "file" && <p className={SMALL}>파일에서 뽑은 글입니다. 읽기만 할 수 있습니다. 바꾸려면 지우고 다시 올리세요.</p>}
          {missingNotes(data).map((n) => <p key={n} className="text-xs text-warning">{n}</p>)}
          {data.documents.map((d) => (
            <div key={d.id} className="min-w-0">
              {(data.documents.length > 1 || d.url) && <div className="mb-1 text-xs font-medium break-all">{d.title}{d.url && <span className="font-normal text-muted-foreground"> · {readableTitle(d.url)}</span>}</div>}
              <div className="mb-1 text-xs text-muted-foreground">{fmtNum(d.charCount)}자</div>
              <div tabIndex={0} role="region" aria-label={`${d.title}의 읽은 글`} className="max-h-72 overflow-y-auto rounded-lg border bg-muted/40 p-3 text-sm break-words outline-none focus-visible:ring-3 focus-visible:ring-ring/50">{d.content ? <EvidenceText text={d.content} /> : "아직 읽은 글이 없습니다."}</div>
            </div>
          ))}
        </>
      )}
    </SheetLikeDialog>
  );
}

export function EditSourceDialog({ agentId, sourceId, onClose }: { agentId: number; sourceId: number; onClose: () => void }) {
  const { data, error } = useRead<SourceDetail>("source_get", { agentId, sourceId });
  // 처음 읽은 값으로 칸을 채운다. 다시 읽어도 쓰던 글은 바꾸지 않는다
  const [first, setFirst] = useState<SourceDetail | null>(null);
  if (data && !first) setFirst(data);
  const busy = !!data && isBusySource(data);
  const lock = { disabled: busy, disabledReason: "읽기가 끝난 뒤에 고칠 수 있습니다." };
  return (
    <SheetLikeDialog title={first ? `${TYPE_LABEL[first.type]} 고치기` : "고치기"} description="새 내용을 다 읽을 때까지는 이전 내용으로 답합니다." onClose={onClose}>
      <Note tone="warning">{PUBLIC_WARNING}</Note>
      <ErrorNote error={error} />
      {!first && !error && <Loading />}
      {first?.type === "text" && <TextSourceForm agentId={agentId} source={{ id: first.id, title: first.title, body: first.edit?.body ?? "" }} onSaved={onClose} {...lock} />}
      {first?.type === "qa" && <QaSourceForm agentId={agentId} source={{ id: first.id, title: first.title, questions: first.edit?.questions ?? [], answer: first.edit?.answer ?? "" }} onSaved={onClose} {...lock} />}
      {first && first.type !== "text" && first.type !== "qa" && <p className={SMALL}>이 자료는 고칠 수 없습니다.</p>}
    </SheetLikeDialog>
  );
}

export function RenameSourceDialog({ agentId, source, onClose }: { agentId: number; source: { id: number; title: string; type: string }; onClose: () => void }) {
  const act = useAct();
  const [title, setTitle] = useState(source.title);
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title="이름 바꾸기" disabled={!title.trim()} onSubmit={async () => { await act("source_rename", { agentId, sourceId: source.id, title }); toast("이름을 바꿨습니다."); }}>
      <Field>
        <FieldLabel htmlFor="source-title">자료 이름</FieldLabel>
        <Input id="source-title" maxLength={TITLE_MAX} value={title} onChange={(e) => setTitle(e.target.value)} />
        {source.type !== "web" && <FieldDescription>제목은 검색에 쓰이므로 이름을 바꾸면 다시 읽습니다.</FieldDescription>}
      </Field>
    </FormDialog>
  );
}

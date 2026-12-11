/** 채팅의 "근거 보기": 답이 인용한 조각의 글과, 올린 파일이면 원본 받기. 관리자 화면의 근거 보기(EvidenceSheet)와 달리 인용한 것만 보인다 */
import { Suspense, lazy, useEffect, useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import type { ChatTransport } from "../shared/chat-controller";
import type { PublicEvidence } from "../shared/protocol";
import { TransportError } from "../shared/sse";
import { readableUrl } from "@/lib/readable-url";

/** 마크다운 라이브러리는 근거를 처음 열 때 받는다(채팅 첫 화면을 무겁게 하지 않는다) */
const EvidenceText = lazy(() => import("@/lib/evidence-text").then((m) => ({ default: m.EvidenceText })));

export type Picked = { conversationId: number; seq: number; no: number };
const failText = (e: unknown) => (e instanceof TransportError ? e.message : "불러오지 못했습니다. 다시 시도해 주세요.");

function Body({ transport, picked }: { transport: ChatTransport; picked: Picked }) {
  const [items, setItems] = useState<PublicEvidence[] | null>(null), [error, setError] = useState<string | null>(null), [saving, setSaving] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    setItems(null); setError(null);
    transport.evidence?.(picked.conversationId, picked.seq).then((r) => live && setItems(r), (e) => live && setError(failText(e)));
    return () => { live = false; };
  }, [transport, picked.conversationId, picked.seq]);
  const download = async (no: number) => {
    setSaving(no); setError(null);
    try { await transport.file?.(picked.conversationId, picked.seq, no); } catch (e) { setError(failText(e)); } finally { setSaving(null); }
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-4">
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      {!items && !error && <span role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner aria-hidden="true" />불러오는 중…</span>}
      {items && !items.length && <p className="text-sm text-muted-foreground">볼 수 있는 근거가 없습니다.</p>}
      <ol className="flex flex-col gap-3">
        {items?.map((i) => (
          <li key={i.no} ref={(el) => { if (el && i.no === picked.no) el.scrollIntoView({ block: "nearest" }); }} className={`min-w-0 rounded-lg border p-3 ${i.no === picked.no ? "border-primary" : ""}`}>
            <div className="flex flex-wrap items-center gap-1.5"><span className="text-xs font-semibold tabular-nums">[{i.no}]</span><span className="min-w-0 font-medium break-words">{i.title}</span></div>
            {i.section && <div className="mt-0.5 text-xs break-words text-muted-foreground">{i.section}</div>}
            {i.url && <a href={i.url} target="_blank" rel="noopener noreferrer" className="text-xs break-all text-primary underline underline-offset-2">{readableUrl(i.url)}</a>}
            <div className="mt-2 text-sm break-words">{i.text ? <Suspense fallback={<span className="text-muted-foreground">…</span>}><EvidenceText text={i.text} /></Suspense> : <span className="text-muted-foreground">자료가 바뀌어 제목만 남았습니다.</span>}</div>
            {i.file && <Button type="button" variant="outline" size="sm" className="mt-2" disabled={saving !== null} onClick={() => void download(i.no)}><Download aria-hidden="true" />{saving === i.no ? "받는 중…" : "원본 파일 받기"}</Button>}
          </li>
        ))}
      </ol>
    </div>
  );
}

export function SourceSheet({ transport, picked, onClose }: { transport: ChatTransport; picked: Picked | null; onClose: () => void }) {
  return (
    <Sheet open={picked !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="w-full gap-2 data-[side=right]:w-full data-[side=right]:sm:max-w-lg">
        <SheetHeader><SheetTitle>답의 근거</SheetTitle><SheetDescription>이 답에 쓴 자료의 일부입니다.</SheetDescription></SheetHeader>
        {picked && <Body transport={transport} picked={picked} />}
      </SheetContent>
    </Sheet>
  );
}

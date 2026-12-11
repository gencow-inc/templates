/**
 * 파일 끌어다 놓기와 고르기. 여러 개는 차례로 하나씩 올리고 파일마다 결과를 보인다. 확장자와 크기는 올리기 전에 확인한다.
 * 파일마다 올리기 번호를 두고 다시 시도해도 같은 번호를 보낸다. 응답을 잃었지만 서버에 저장된 파일이 다시 시도로 둘이 되지 않는다.
 * 에이전트에 이미 있는 파일(내용이 같은 것)은 서버가 새로 만들지 않고 "duplicate"로 답한다. 그 줄은 건너뛴 것으로 보인다.
 */
import { useId, useRef, useState } from "react";
import { Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { MAX_FILE_BYTES, SUPPORTED_EXT } from "../../../../gencow/constants";
import { SMALL } from "../ui";
import { ActionFailure, errCode, errText } from "../../lib/hooks";
import { useUpload } from "../../lib/upload";
import { fmtSize } from "../../lib/format";

const MAX_MB = Math.round(MAX_FILE_BYTES / 1024 / 1024);
const FORMATS = "TXT, Markdown, CSV, 글자가 있는 PDF, DOCX, XLSX, PPTX, HWPX, HWP";
type Row = { key: number; uploadKey: string; file: File; state: "wait" | "rejected" | "uploading" | "done" | "same" | "failed"; message?: string };
/** 서버의 답을 받지 못했다(연결이 끊김, 플랫폼이 요청을 거절함). 저장됐을 수도 있다 */
const NO_REPLY = "서버의 응답을 받지 못했습니다. 올라갔을 수도 있습니다. 다시 시도해도 같은 파일은 한 번만 들어갑니다";
const GAP_MS = 1000, RETRY_MS = [3000, 6000, 12000, 20000];
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const newKey = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);

function checkFile(f: File): string | null {
  const ext = /\.([^.]+)$/.exec(f.name)?.[1]?.toLowerCase() ?? "";
  if (!(SUPPORTED_EXT as readonly string[]).includes(ext)) return `지원하지 않는 형식입니다. 지원: ${FORMATS}`;
  if (f.size > MAX_FILE_BYTES) return `파일 하나는 ${MAX_MB}MB까지입니다.`;
  if (!f.size) return "빈 파일입니다.";
  return null;
}

/** onClose가 있으면(대화상자 안) "닫기" 버튼을 보인다 */
export function FileUploader({ agentId, disabled, disabledReason, onClose }: { agentId: number; disabled?: boolean; disabledReason?: string; onClose?: () => void }) {
  const upload = useUpload();
  const id = useId();
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false), [over, setOver] = useState(false);
  const seq = useRef(0), input = useRef<HTMLInputElement>(null);

  const add = (list: FileList | null) => {
    const next = Array.from(list ?? []).map((file): Row => { const bad = checkFile(file); return { key: ++seq.current, uploadKey: newKey(), file, state: bad ? "rejected" : "wait", message: bad ?? undefined }; });
    setRows((r) => [...r, ...next]);
  };
  const patch = (key: number, p: Partial<Row>) => setRows((r) => r.map((x) => (x.key === key ? { ...x, ...p } : x)));
  const waiting = rows.filter((r) => r.state === "wait" || r.state === "failed");
  const start = async () => {
    setBusy(true);
    for (const [i, row] of waiting.entries()) {
      patch(row.key, { state: "uploading", message: undefined });
      try {
        // 연달아 올리면 플랫폼의 작업 등록 한도(429)에 걸려 답이 오지 않는다. uploadKey가 같으면 한 번만 들어가므로 물러나며 다시 보낸다
        let r: Awaited<ReturnType<typeof upload>> | undefined;
        for (let attempt = 0; ; attempt++) {
          try { r = await upload(row.file, agentId, row.uploadKey); break; }
          catch (e) { if (e instanceof ActionFailure || attempt >= RETRY_MS.length) throw e; await sleep(RETRY_MS[attempt]); }
        }
        patch(row.key, r.status === "duplicate" ? { state: "same", message: `내용이 같은 자료 "${r.title}"` } : { state: "done" });
      }
      catch (e) {
        patch(row.key, { state: "failed", message: e instanceof ActionFailure ? errText(e) : NO_REPLY });
        // 한도에 닿으면 남은 파일도 들어가지 않는다. 더 보내지 않는다
        if (errCode(e) === "QUOTA_EXCEEDED") { for (const rest of waiting.slice(i + 1)) patch(rest.key, { state: "failed", message: "자료 한도에 닿아 올리지 않았습니다. 쓰지 않는 자료를 지운 뒤 다시 시도하세요" }); break; }
      }
      if (i < waiting.length - 1) await sleep(GAP_MS);
    }
    setBusy(false);
  };
  const STATE: Record<Row["state"], string> = { wait: "올리기 전", rejected: "올릴 수 없음", uploading: "올리는 중…", done: "올렸습니다. 읽기 상태는 목록에서 봅니다", same: "이미 있어 건너뛰었습니다", failed: "실패" };

  return (
    <div className="flex flex-col gap-2">
      <div
        className={cn("flex flex-col items-center gap-2 rounded-lg border border-dashed p-4 text-center", over && "border-primary bg-accent")}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); add(e.dataTransfer.files); }}
      >
        <Upload aria-hidden="true" className="size-5 text-muted-foreground" />
        <p className="text-sm">파일을 여기에 끌어다 놓거나</p>
        <Button type="button" variant="outline" onClick={() => input.current?.click()}>파일 고르기</Button>
        <input ref={input} id={id} type="file" multiple accept={SUPPORTED_EXT.map((e) => `.${e}`).join(",")} className="sr-only" tabIndex={-1} aria-label="올릴 파일" onChange={(e) => { add(e.target.files); e.target.value = ""; }} />
        <p className={SMALL}>{FORMATS}. 파일 하나 {MAX_MB}MB까지. 스캔한 문서의 글자는 읽지 못합니다.</p>
      </div>
      {rows.length > 0 && (
        <ul className="flex flex-col divide-y rounded-lg border" aria-label="올릴 파일 목록">
          {rows.map((r) => (
            <li key={r.key} className="flex items-start justify-between gap-2 px-3 py-2">
              <div className="min-w-0 text-sm">
                <div className="break-all font-medium">{r.file.name} <span className="font-normal text-muted-foreground">{fmtSize(r.file.size)}</span></div>
                <div role="status" className={cn("text-xs", r.state === "failed" || r.state === "rejected" ? "text-danger" : r.state === "done" ? "text-success" : "text-muted-foreground")}>{STATE[r.state]}{r.message ? `: ${r.message}` : ""}</div>
              </div>
              {r.state !== "uploading" && <Button type="button" variant="ghost" size="icon-xs" aria-label={`${r.file.name} 목록에서 빼기`} onClick={() => setRows((x) => x.filter((y) => y.key !== r.key))}><X aria-hidden="true" /></Button>}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" disabled={disabled || busy || !waiting.length} onClick={() => void start()}>{busy ? "올리는 중…" : `읽기 시작${waiting.length ? ` (${waiting.length}개)` : ""}`}</Button>
        {onClose && <Button type="button" variant="outline" disabled={busy} onClick={onClose}>닫기</Button>}
        {disabled && disabledReason && <span className={SMALL}>{disabledReason}</span>}
      </div>
    </div>
  );
}

/** 파일 올리기(procedure files.upload)와 문서 변환의 시작. 올리기의 응답 모양은 actions.run과 같다 */
import { useCallback } from "react";
import { api } from "../../gencow/api";
import { ActionFailure, bump, origin, useAct, useFn, type Res } from "./hooks";

type Ticket = { documentId: number; token: string };
/**
 * 문서(PDF, DOCX, HWP 등)의 변환을 시작한다. 플랫폼은 파일을 올린 사람이 시작한 변환만 받으므로 서버가 아니라 화면이 부른다.
 * 시작하지 못하면 자료는 제한 시간 뒤 실패로 바뀌고 "다시 읽기"로 이어 할 수 있다.
 */
export function useConvert() {
  const start = useFn(api.rag.convert);
  return useCallback(async (ticket?: Ticket) => {
    if (!ticket) return;
    try { await start({ documentId: ticket.documentId, token: ticket.token }); }
    catch { throw new Error("파일은 저장했지만 문서 변환을 시작하지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요."); }
    finally { bump(); }
  }, [start]);
}

/** "다시 읽기". 변환이 필요한 문서면 변환까지 시작한다 */
export function useRetrySource() {
  const act = useAct(), convert = useConvert();
  return useCallback(async (agentId: number, sourceId: number) => convert((await act<{ convert?: Ticket }>("source_retry", { agentId, sourceId })).convert), [act, convert]);
}

export function useUpload() {
  const upload = useFn(api.files.upload), convert = useConvert();
  return useCallback(async (file: File, agentId: number, uploadKey?: string) => {
    const r = (await upload({ file, agentId, origin, ...(uploadKey ? { uploadKey } : {}) })) as Res<{ sourceId: number; status: "queued" | "duplicate"; title?: string; convert?: Ticket }>;
    if (!r.ok) throw new ActionFailure(r.error, r.requestId);
    bump();
    await convert(r.result.convert);
    return r.result;
  }, [upload, convert]);
}

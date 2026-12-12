/** 파일 올리기(procedure files.upload)와 "다시 읽기". 올리기의 응답 모양은 actions.run과 같다. 문서 변환은 서버가 시작한다 */
import { useCallback } from "react";
import { api } from "../../gencow/api";
import { ActionFailure, bump, origin, useAct, useFn, type Res } from "./hooks";

/** "다시 읽기". 변환이 필요한 문서의 변환은 서버가 시작한다 */
export function useRetrySource() {
  const act = useAct();
  return useCallback(async (agentId: number, sourceId: number) => { await act("source_retry", { agentId, sourceId }); }, [act]);
}

export function useUpload() {
  const upload = useFn(api.files.upload);
  return useCallback(async (file: File, agentId: number, uploadKey?: string) => {
    const r = (await upload({ file, agentId, origin, ...(uploadKey ? { uploadKey } : {}) })) as Res<{ sourceId: number; status: "queued" | "duplicate"; title?: string }>;
    if (!r.ok) throw new ActionFailure(r.error, r.requestId);
    bump();
    return r.result;
  }, [upload]);
}

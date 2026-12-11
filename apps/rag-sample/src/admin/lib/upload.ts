/** 파일 올리기(procedure files.upload). 응답 모양은 actions.run과 같다 */
import { useCallback } from "react";
import { api } from "../../gencow/api";
import { ActionFailure, bump, origin, useFn, type Res } from "./hooks";

export function useUpload() {
  const upload = useFn(api.files.upload);
  return useCallback(async (file: File, agentId: number, uploadKey?: string) => {
    const r = (await upload({ file, agentId, origin, ...(uploadKey ? { uploadKey } : {}) })) as Res<{ sourceId: number; status: "queued" | "duplicate"; title?: string }>;
    if (!r.ok) throw new ActionFailure(r.error, r.requestId);
    bump();
    return r.result;
  }, [upload]);
}

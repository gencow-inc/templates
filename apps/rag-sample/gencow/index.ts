/**
 * gencow/index.ts — 진입점. 화면 procedure, 올리기, 미리보기 스트림, 랜딩의 공개 경로, 작업 실행기(예약 실행 + 15분 cron), 변환 워크플로를 등록한다.
 * 익명으로 열린 것은 랜딩의 공개 경로(gencow/public.ts)뿐이다.
 */
import "./runtime";
import { cron, defineApi, v } from "@gencow/core";
import { procedure } from "./runtime";
import { read, run } from "./web";
import { uploadProcedures } from "./uploads";
import { previewStream } from "./stream";
import { publicRoutes } from "./public";
import { convertDocument } from "./convert";
import { runJobTick, runMaintenance } from "./lib/data/system";
import { logError } from "./lib/errors";
import { CONVERT_WORKFLOW } from "./lib/ingest";

// 내부 procedure의 이름은 문자열을 직접 쓴다. 배포 도구가 소스의 글자에서 이름을 찾아 cron을 등록하기 때문이다(test/boundary.test.ts)
/** 작업 실행기의 한 실행. 던지면 플랫폼이 다시 시도해 겹치므로 던지지 않는다. 다음 cron 틱이 이어 한다 */
export const jobsTick = procedure.internal.name("jobs.tick").input(v.object({ jobId: v.optional(v.number()) }))
  .handler(async ({ context: ctx, input }: { context: any; input: { jobId?: number } }) => {
    try { return await runJobTick(ctx, { jobId: input?.jobId }); }
    catch (e) { logError("jobs.tick", e); return { claimed: false, batches: 0, ms: 0, error: true }; }
  });

/** 15분 cron 틱(최소 주기가 15분이다) */
export const maintenance = procedure.internal.name("maintenance.run").handler(async ({ context: ctx }: { context: any }) => runMaintenance(ctx));
const maintenanceCron = cron.name("maintenance").interval({ minutes: 15 }).handler(maintenance);

/**
 * 올린 사람이 아닌 실행의 문서 변환을 승인한다(CLI 0.2.4부터). 변환은 올리기와 "다시 읽기" 액션이 예약 작업(`runAfter`)으로 시작하므로
 * 실행에 사용자가 없다(`actor === null`). 이 워크플로(`rag.convert`)만 승인하고, 나머지는 거절한다(`DOCUMENT_STORAGE_SCOPE_FORBIDDEN`).
 * 사용자가 올린 파일의 `uploader`는 비어 있지 않으므로 `uploader === null`은 확인하지 않는다. DB를 읽을 수 없다:
 * 권한은 시작하는 액션(teamAgent)과 워크플로의 convert_token 확인(lib/ingest.ts의 runConvert)이 맡는다.
 */
export function authorizeDocumentRead({ actor, workflow }: { actor: { userId: string } | null; workflow: { name: string } }): boolean {
  return actor === null && workflow.name === CONVERT_WORKFLOW;
}

export default defineApi({
  procedures: { read, run, jobsTick, maintenance, ...uploadProcedures },
  httpRoutes: { previewStream, ...publicRoutes },
  workflows: { convertDocument },
  crons: { maintenanceCron },
});

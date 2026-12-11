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

export default defineApi({
  procedures: { read, run, jobsTick, maintenance, ...uploadProcedures },
  httpRoutes: { previewStream, ...publicRoutes },
  workflows: { convertDocument },
  crons: { maintenanceCron },
});

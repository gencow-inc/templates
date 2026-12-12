/**
 * gencow/convert.ts — 문서 변환 워크플로. 플랫폼의 문서 변환은 워크플로 안에서만 부를 수 있다
 * (https://docs.gencow.com/docs/guides/document-conversion).
 * 파일을 올리거나 "다시 읽기"를 누르면 서버의 액션이 `rag.convert({ documentId, token })`를 예약 작업으로 시작한다(lib/ingest.ts의 startConvert).
 * 예약 작업에는 올린 사람이 없으므로 gencow/index.ts의 `authorizeDocumentRead`가 이 워크플로의 변환을 승인한다. 인자에는 문서 id와 표만 넣는다.
 * 변환한 글은 단계 결과(플랫폼 표)에 남기지 않는다: 한 단계 안에서 변환하고 바로 색인한 뒤 개수만 돌려준다.
 * 시작은 로그인한 사용자도 부를 수 있지만, 문서의 convert_token과 같은 표가 없으면 아무것도 하지 않는다(lib/ingest.ts의 runConvert).
 */
import { v } from "@gencow/core";
import { workflow } from "./runtime";
import { CONVERT_WORKFLOW } from "./lib/ingest";
import { runConvertDocument } from "./lib/data/system";

export const convertDocument = workflow
  .name(CONVERT_WORKFLOW)
  .input(v.object({ documentId: v.number(), token: v.string() }))
  .maxDuration("5m")
  .retries(1)
  .handler(async (wf, input) =>
    wf.step("convert-and-index", async () => runConvertDocument(wf as any, input, (i) => wf.services.document.convert(i))));

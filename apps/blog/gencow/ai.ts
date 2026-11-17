// ⚠️ 이 파일은 Gencow AI 엔진이 자동 생성합니다. 직접 수정하지 마세요.
// ⚠️ 에러 발생 시 코드를 수정하지 말고 환경변수(.env)를 확인하거나 `npx gencow add AI`로 재설치하세요.
// ⚠️ PROXY_URL/API_KEY 관련 코드를 삭제하면 클라우드 배포 시 AI가 작동하지 않습니다.
// ⚠️ Do not import createOpenAI from "@ai-sdk/openai" in app code. Use createGencowAI().

export {
  createGencowAI,
  ensureGencowAI,
  consumeGencowImageCredits,
  type GencowAIProvider,
  type GencowAIProviderSettings,
} from "./ai-provider";
export { wrapGencowAIError } from "./ai-errors";
export { gencowStreamText } from "./ai-facade";
export type {
  AiChatResult,
  AiFilePart,
  AiImagePart,
  AiMessage,
  AiMessageContent,
  AiSpeechAudioFormat,
  AiSpeechJobStatus,
  AiSpeechSynthesizeInput,
  AiSpeechSynthesizeResult,
  AiSpeechTimestampGranularity,
  AiSpeechTranscribeInput,
  AiSpeechTranscriptionJob,
  AiSpeechTranscriptionResponseFormat,
  AiSpeechVoice,
  AiTextModel,
  AiTextPart,
  VisionExtractTextInput,
  VisionExtractTextResult,
} from "./ai-facade";
export type {
  AiImageSize,
  AiImageQuality,
  AiImageFormat,
  AiImageBackground,
  AiImageModeration,
  AiImageGenerateOptions,
  AiGeneratedImage,
  AiImageGenerateResult,
} from "./ai-image";

export { ai } from "./ai-facade";

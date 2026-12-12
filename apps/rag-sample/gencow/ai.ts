// ⚠️ 이 파일은 Gencow AI 엔진이 자동 생성합니다. 직접 수정하지 마세요.
// ⚠️ 에러 발생 시 코드를 수정하지 말고 backend env 파일(gencow/.env 기본값)의 fallback 설정을 확인하거나 `npx gencow add AI`로 재설치하세요.
// ⚠️ 생성된 AI provider 설정을 삭제하면 배포 후 AI가 작동하지 않을 수 있습니다.
// ⚠️ Do not import createOpenAI from "@ai-sdk/openai" in app code. Use createGencowAI().

export {
  createGencowAI,
  ensureGencowAI,
  consumeGencowImageCredits,
  type GencowAIProvider,
  type GencowAIProviderSettings,
} from "./ai-provider";
export { GencowEmbeddingResultError } from "./ai-embedding-result";
export { GencowAIError, toGencowAIError, wrapGencowAIError } from "./ai-errors";
export type { GencowAIErrorInit, GencowAIStateChanged } from "./ai-errors";
export { gencowStreamText } from "./ai-facade";
export { AI_MODEL_CATALOG_VERSION, resolveAiModelCapability, type AiModelCapability } from "./ai-model-catalog";
export type {
  AiChatResult,
  AiCommonOptions,
  AiResponseFormat,
  AiStreamResult,
  AiTextResult,
  AiWarning,
  AiFilePart,
  AiImagePart,
  AiMessage,
  AiMessageContent,
  AiSpeechAudioFormat,
  AiSpeechJobStatus,
  AiSpeechSynthesizeInput,
  AiSpeechSynthesizeResult,
  AiSpeechSynthesisJobInput,
  AiSpeechTranscript,
  AiSpeechTranscribeInput,
  AiSpeechTranscriptionJob,
  AiSpeechTranscriptionResponseFormat,
  AiSpeechVoice,
  AiSpeechVoiceCatalog,
  AiSpeechVoiceCatalogItem,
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
  AiReferenceImage,
} from "./ai-image";
export { GencowAIImageError } from "./ai-image";

export { GencowAIImageJobError } from "./ai-image-jobs";
export type {
  AiImageJob,
  AiImageJobStatus,
  AiImageJobResult,
  AiImageStartOptions,
  AiImageWaitOptions,
  AiImageDiagnostic,
} from "./ai-image-jobs";

export { ai } from "./ai-facade";

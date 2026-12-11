/** gencow/lib/features.ts — 환경 변수가 켠 기능. 화면에는 켜짐 여부만 간다 */
import { env } from "./pure";
import { appSecret } from "./token";

/** 웹사이트 자료: Cloudflare `/crawl`로 읽는다. 계정 ID와 API 토큰이 있어야 한다 */
export const webEnabled = () => env("RAG_WEB_SOURCES") === "1" && !!env("CLOUDFLARE_ACCOUNT_ID") && !!env("CLOUDFLARE_API_TOKEN");
/** `secret`: 랜딩의 질문을 받을 수 있는가(RAG_APP_SECRET) */
export const features = () => ({ secret: !!appSecret(), web: webEnabled() });

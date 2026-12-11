/**
 * gencow/lib/token.ts — 게스트 토큰: `v1.<base64url(JSON)>.<base64url(HMAC-SHA256)>`. 암호화가 아니므로 비밀을 담지 않는다.
 * 서명 키는 RAG_APP_SECRET에서 용도 이름으로 유도한다. 비밀값을 바꾸면 모든 토큰과 IP 차단이 무효가 된다.
 */
import { b64url, env, hmacB64url, safeEqual, unb64url } from "./pure";

export type TokenBody = { /** visitors.id */ vid: number; /** visitors.token_version */ tv: number; exp: number };

export const SECRET_MIN = 32;
/** 비밀값이 없거나 짧으면 null. 공개 경로는 닫힌다 */
export function appSecret(): string | null {
  const s = env("RAG_APP_SECRET");
  return s && new TextEncoder().encode(s).length >= SECRET_MIN ? s : null;
}
const derive = async (purpose: "visitor-token" | "ip-hash" | "rate-key") => {
  const s = appSecret();
  if (!s) throw new Error("app_secret_missing");
  return hmacB64url(s, `rag-sample:${purpose}`);
};

export async function signToken(body: TokenBody): Promise<string> {
  const payload = b64url(new TextEncoder().encode(JSON.stringify(body)));
  return `v1.${payload}.${await hmacB64url(await derive("visitor-token"), `v1.${payload}`)}`;
}
/** 서명만 확인한다. 만료와 방문자 행의 확인은 부르는 쪽이 한다(만료한 토큰은 같은 방문자를 이어 주는 데 쓴다) */
export async function readToken(token: unknown): Promise<TokenBody | null> {
  if (typeof token !== "string" || token.length > 2000) return null;
  const [v, payload, sig, extra] = token.split(".");
  if (v !== "v1" || !payload || !sig || extra !== undefined) return null;
  if (!safeEqual(sig, await hmacB64url(await derive("visitor-token"), `v1.${payload}`))) return null;
  try {
    const b = JSON.parse(new TextDecoder().decode(unb64url(payload)));
    return Number.isInteger(b.vid) && Number.isInteger(b.tv) && Number.isFinite(b.exp) ? b : null;
  } catch { return null; }
}
/** IP는 원문을 저장하지 않는다 */
export const hashIp = async (ip: string) => hmacB64url(await derive("ip-hash"), ip);
/** 속도 제한 카운터의 키. 칸 + 범위(agentId 또는 "app") + IP, 게스트, 사용자 */
export const rateKey = async (bucket: string, scope: string | number, who: string) => `pub:${await hmacB64url(await derive("rate-key"), `${bucket}:${scope}:${who}`)}`;

/** dev에서 둘 다 온 기록이 있다(문서에는 없음). 둘 다 없으면 한 칸을 함께 쓴다(닫는 쪽) */
export const clientIp = (headers: { get(name: string): string | null }) => (headers.get("cf-connecting-ip") || headers.get("x-real-ip") || "unknown").trim().slice(0, 64);

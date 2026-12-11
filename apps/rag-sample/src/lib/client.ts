/** 랜딩과 관리 화면이 함께 쓰는 Gencow 클라이언트와 로그인 */
import { createAuthClient, createGencowClient } from "@gencow/client";
import { api } from "../gencow/api";

export const baseUrl = import.meta.env.VITE_API_URL ?? window.location.origin;
export const auth = createAuthClient(baseUrl);
export const apiClient = createGencowClient({ api, baseUrl, auth });

/** 로그인 정보를 붙인 fetch(로그인하지 않았으면 그대로 보낸다) */
export async function authedFetch(path: string, init: RequestInit): Promise<Response> {
  const strategy = apiClient.auth.strategy;
  await strategy.ensureValidAccessToken?.();
  return fetch(`${baseUrl}${path}`, strategy.applyAuth(init));
}
/** 클라이언트의 signOut은 Content-Type 없이 보내 서버가 415로 거절할 수 있다. 먼저 JSON으로 세션을 끝낸다 */
export async function signOut() {
  await authedFetch("/api/auth/sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => null);
  await auth.signOut();
}

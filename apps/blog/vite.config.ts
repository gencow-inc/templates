import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

/**
 * OAuth 탐색용 정적 메타데이터. 루트 `/.well-known/*`는 백엔드(/api/*)가 받을 수 없어 빌드 때 파일로 만들고,
 * 점으로 시작하는 폴더는 배포에서 빠지므로 `public/_redirects`가 `/oauth-meta/*.json`으로 연결한다.
 * 앱 주소(VITE_API_URL, `gencow deploy`가 .env에 기록)가 있을 때만 만든다. 없으면 클라이언트는
 * 401의 `resource_metadata`가 가리키는 `/api/oauth/*` 동적 메타데이터를 쓴다.
 */
function oauthWellKnown(origin: string | undefined): Plugin {
  return {
    name: "oauth-well-known",
    generateBundle() {
      if (!origin) return;
      const base = origin.replace(/\/$/, "");
      const as = JSON.stringify({
        issuer: `${base}/api/oauth`,
        authorization_endpoint: `${base}/oauth/authorize`,
        token_endpoint: `${base}/api/oauth/token`,
        registration_endpoint: `${base}/api/oauth/register`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        scopes_supported: ["blog"],
      });
      const res = JSON.stringify({ resource: `${base}/api/mcp`, authorization_servers: [`${base}/api/oauth`], bearer_methods_supported: ["header"], scopes_supported: ["blog"] });
      const emit = (fileName: string, source: string) => this.emitFile({ type: "asset", fileName, source });
      emit("oauth-meta/as.json", as);
      emit("oauth-meta/resource.json", res);
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  return {
    plugins: [react(), oauthWellKnown(env.VITE_API_URL)],
    resolve: { alias: { "@": path.resolve(__dirname, "./src") } },
    server: { port: 5174 },
  };
});

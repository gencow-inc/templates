import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

const API = "http://localhost:5517";
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": path.resolve(__dirname, "./src") } },
  // 로컬 개발: VITE_API_URL이 없으면 화면이 같은 출처의 /api를 부르고, 여기서 `gencow dev --local`로 넘긴다
  server: { port: 5236, strictPort: true, proxy: { "/api": { target: API, changeOrigin: true, headers: { origin: API } }, "/ws": { target: "ws://localhost:5517", ws: true } } },
});

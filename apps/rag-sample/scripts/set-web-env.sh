#!/usr/bin/env bash
# 배포한 dev 앱에 웹사이트 자료 설정(Cloudflare 계정 ID, API 토큰)을 넣고 기능을 켠다.
# 값은 물어보는 칸에 붙여 넣는다. 토큰은 화면에 보이지 않고, 파일·셸 기록에 남기지 않는다.
# 쓰는 법: bash scripts/set-web-env.sh   (어느 폴더에서 불러도 된다)
# 운영 앱(--prod)에는 넣지 않는다. 운영에는 따로 `gencow env set --prod`를 쓴다.
set -euo pipefail

cd "$(dirname "$0")/.."
[ -f gencow.json ] || { echo "gencow.json이 없습니다. 먼저 gencow deploy로 dev 앱을 만드세요." >&2; exit 1; }
APP_ID=$(node -e 'console.log(JSON.parse(require("fs").readFileSync("gencow.json","utf8")).appId || "")')
[ -n "$APP_ID" ] || { echo "gencow.json에 appId가 없습니다." >&2; exit 1; }
case "$APP_ID" in *-prod*) echo "운영 앱으로 보입니다. 이 스크립트는 dev 앱에만 씁니다." >&2; exit 1 ;; esac

# 로컬 전용 .env(RAG_FAKE_AI 등)를 잠시 치워 둔다. 끝나면(중간에 멈춰도) 되돌린다
STASH=""
restore() {
  if [ -n "$STASH" ] && [ -f "$STASH" ]; then mv -f "$STASH" .env; fi
}
trap restore EXIT INT TERM
if [ -f .env ]; then STASH="$(mktemp "${TMPDIR:-/tmp}/rag-env.XXXXXX")"; mv .env "$STASH"; fi

echo "대상: dev 앱 https://${APP_ID}.gencow.app"
echo
read -rp "CLOUDFLARE_ACCOUNT_ID (Cloudflare 계정 ID, 32자): " ACCOUNT
ACCOUNT="${ACCOUNT//[$'\t\r\n ']/}"
[[ "$ACCOUNT" =~ ^[0-9a-f]{32}$ ]] || { echo "계정 ID는 숫자와 a-f로 된 32자입니다. 아무것도 바꾸지 않았습니다." >&2; exit 1; }
read -rsp "CLOUDFLARE_API_TOKEN 붙여넣기 (화면에 안 보임): " TOKEN; echo
TOKEN="${TOKEN//[$'\t\r\n ']/}"
[[ "$TOKEN" =~ ^[A-Za-z0-9_-]{30,}$ ]] || { echo "API 토큰 모양이 아닙니다. 아무것도 바꾸지 않았습니다." >&2; exit 1; }

echo
echo "넣는 중..."
npx gencow env set "CLOUDFLARE_ACCOUNT_ID=$ACCOUNT" "CLOUDFLARE_API_TOKEN=$TOKEN" "RAG_WEB_SOURCES=1"
unset ACCOUNT TOKEN
echo
echo "지금 dev 앱의 변수 이름(값은 보이지 않음):"
npx gencow env list

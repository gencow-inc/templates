# rag-sample — RAG 샘플

자료를 넣은 챗봇을 여러 개 만들고, 랜딩 페이지에서 하나를 골라 묻는 [Gencow](https://docs.gencow.com) 샘플 앱이다. 복사해서 랜딩부터 고쳐 쓰는 것을 전제로 한다.

> 로컬에서 가짜 AI로 확인했고, 배포한 앱에서는 화면과 PDF·DOCX 읽기까지 확인했다. 실제 AI의 답, HWP·XLSX·PPTX 읽기, 웹사이트 자료는 아직 확인하지 않았다.

## 누가 무엇을 하나

| 사람 | 할 수 있는 일 |
|---|---|
| 게스트(로그인 안 함) | 랜딩에서 챗봇을 골라 묻는다. 관리자가 게스트 검색을 끄면 못 한다 |
| 사용자(가입한 사람) | 게스트 검색과 상관없이 랜딩에서 묻는다. 관리 화면은 못 본다 |
| 관리자 | 챗봇, 자료, 모든 대화, 분석, 사용자, 설정을 다룬다 |

**처음 가입한 사람이 관리자가 된다.** 배포하면 다른 사람보다 먼저 가입한다. 그 뒤 가입한 사람은 사용자이고, 관리자가 "사용자와 설정"에서 관리자로 바꾼다. 마지막 관리자는 사용자로 바꿀 수 없다.

## 로컬에서 실행

Node.js 24와 pnpm이 필요하다. 로컬 서버가 쓰는 [Bun](https://bun.sh)(1.4.2 이상)은 `pnpm install`이 함께 설치한다. 로컬 실행에는 Gencow 로그인이 필요 없다.

**`gencow dev`는 `--local`이 없으면 클라우드 dev 앱에 배포한다.** `pnpm dev`에는 `--local`이 붙어 있다.

```bash
pnpm install
cp .env.example .env    # RAG_APP_SECRET을 채운다: openssl rand -base64 32
pnpm codegen            # src/gencow/ 생성(커밋하지 않는다)
pnpm dev                # API http://localhost:5517
pnpm web:dev            # 화면 http://localhost:5236 (다른 터미널에서)
```

1. `http://localhost:5236/login`에서 가입한다. 첫 계정이라 관리 화면(`/admin`)으로 간다.
2. "사용자와 설정 → 설정"에서 앱 전체 하루 답변 한도를 정한다. 비어 있으면 답하지 않는다.
3. "새 에이전트"로 챗봇을 만들고 자료를 넣는다. 자료가 "읽기 끝"이 되면 미리보기에서 묻는다.
4. "게시"를 누르면 랜딩(`/`)의 챗봇 목록에 나온다.

로컬이 배포 앱과 다른 점: 가짜 AI라 답의 품질을 볼 수 없다. 파일은 글 파일(TXT, MD, CSV)과 PDF, DOCX만 읽힌다(HWP, XLSX, PPTX는 배포한 앱에서만). 행 단위 정책(RLS)을 강제하지 않는다. 실시간 알림이 오지 않아 화면이 주기적으로 다시 읽는다.

## 어디를 고치나

| 고칠 것 | 파일 |
|---|---|
| **랜딩의 문구와 배치** | `src/landing/Landing.tsx` (문구는 위쪽의 `COPY`) |
| 질문 입력칸, 질문과 답의 모양 | `src/components/chat/Composer.tsx`, `Messages.tsx` |
| 색, 글꼴, 둥글기 | `src/styles.css` |
| 랜딩이 서버와 주고받는 것 | `src/landing/api.ts`, `gencow/public.ts` |
| 답변 지시문의 틀, 근거 고르기 | `gencow/lib/answer/prompt.ts`, `gencow/lib/search.ts` |
| 한도와 크기 같은 숫자 | `gencow/constants.ts` |
| 역할과 권한 | `gencow/lib/roles.ts`, `gencow/lib/rls.ts` |
| 관리 화면의 메뉴 | `src/admin/routes.ts`, `src/admin/components/Shell.tsx` |

`gencow/schema.ts`를 고쳤으면 `pnpm db:generate`로 마이그레이션을 만든다.

## 환경 변수

로컬은 앱 폴더의 `.env`, 배포 앱은 `gencow env set KEY=VALUE`에 넣는다. 값은 커밋하지 않는다.

| 이름 | 필요 | 설명 |
|---|---|---|
| `RAG_APP_SECRET` | 필수 | 32자 이상의 임의 값. 게스트 토큰 서명과 IP 해시에 쓴다. 없으면 게시와 랜딩의 질문이 막힌다. 바꾸면 게스트가 이어 가던 대화와 IP 차단이 풀린다 |
| `APP_PUBLIC_URL` | 필수 | 앱의 주소 |
| `RAG_WEB_SOURCES=1`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` | 웹사이트 자료를 쓰면 | 셋이 모두 있어야 자료 화면에 "웹사이트"가 나온다. 토큰에는 `Browser Run - Edit` 권한 하나만 준다. 배포한 dev 앱에는 `bash scripts/set-web-env.sh`로 넣는다 |
| `RAG_WEB_MAX_PAGES` | 선택(기본 200) | 한 번에 읽는 쪽 수의 상한. Cloudflare 무료 요금제면 100 이하로 둔다 |
| `RAG_FAKE_AI` | 로컬만 | `1`이고 주소가 localhost일 때만 가짜 AI를 쓴다. **배포 앱에 넣지 않는다** |
| `RAG_DEBUG_ERRORS` | 원인을 볼 때만 | `1`이면 서버 로그에 오류 원문이 남는다 |

## 배포

`gencow.json`(배포할 앱의 연결 정보)은 샘플에 넣지 않았다. 복사한 앱에서는 `.gitignore`의 `gencow.json` 줄을 지운다.

```bash
mv .env .env.local-only                 # CLI가 .env에 VITE_API_URL을 쓴다. 로컬 설정을 잠시 치워 둔다
pnpm exec gencow login
pnpm exec gencow app create my-rag-app  # 처음 한 번
pnpm codegen && pnpm build
pnpm exec gencow env set RAG_APP_SECRET="$(openssl rand -base64 32)"
pnpm exec gencow env set APP_PUBLIC_URL=https://<앱 ID>.gencow.app
pnpm exec gencow deploy --static dist/
mv .env.local-only .env
```

- `--static dist/`가 없으면 화면이 올라가지 않는다.
- 배포한 뒤 **바로 가입해 관리자가 된다.**
- 배포 앱은 답마다 Gencow 크레딧을 쓴다. 앱 전체와 챗봇마다 하루 답변 한도를 정해야 게시할 수 있다.
- 게스트 검색은 처음부터 켜져 있다. 회사 안에서만 쓰려면 배포하자마자 끈다.

## 시험

```bash
pnpm typecheck
pnpm test     # 외부 서비스 없이 돈다(PGlite)
pnpm build
```

## 알아 둘 것

- **자료는 묻는 사람에게 알려질 수 있다.** 비밀번호, 개인정보, 안에만 둘 내용을 넣지 않는다. 챗봇마다 볼 사람을 나누는 기능은 없다. 랜딩에 들어온 사람은 게시한 챗봇 모두에게 물을 수 있다.
- 가입에 승인이나 이메일 확인이 없다. 게스트 검색을 꺼도 가입하면 물을 수 있다.
- PDF, DOCX, HWP 같은 문서의 변환은 **올린 사람의 브라우저가 시작한다.** Gencow가 파일을 올린 사람이 시작한 변환만 받기 때문이다. 파일을 올리는 화면을 새로 만들면 `src/admin/lib/upload.ts`의 `useUpload`와 `useRetrySource`를 쓴다.
- 자료는 다 읽으면 게시하지 않아도 답에 바로 쓰인다. 모델과 지시문은 게시해야 바뀐다.
- 대화를 지우면 되돌릴 수 없다. 보관 기간을 비우면 대화를 지우지 않는다.
- 게스트는 브라우저마다 한 사람으로 본다. 브라우저 저장소를 지우면 새 게스트가 된다.

## 라이선스

[MIT](LICENSE). 이 앱이 쓰는 Gencow, Cloudflare 같은 서비스의 이용 약관과 설치되는 패키지의 라이선스는 따로 적용된다.

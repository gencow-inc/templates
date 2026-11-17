import { useEffect, useRef, useState, type FormEvent } from "react";
import { useAuth, useMutation, useQuery } from "@gencow/react";
import { api } from "./gencow/api";
import { auth, baseUrl } from "./lib/gencow";
import { renderMarkdown } from "./markdown";
import { site } from "./site.config";

type PostItem = { id: number; slug: string; title: string; summary: string | null; tags: string[]; publishedAt: string | null };
type AdminItem = PostItem & { status: string; updatedAt: string };
type FullPost = PostItem & { body: string };
type EditPost = AdminItem & { body: string };

function useRoute() {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const on = () => setPath(window.location.pathname);
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, []);
  const go = (to: string) => {
    if (to !== window.location.pathname + window.location.search) window.history.pushState({}, "", to);
    setPath(to.split("?")[0]);
    window.scrollTo(0, 0);
  };
  return { path, go };
}

function Link({ to, go, children, className }: { to: string; go: (t: string) => void; children: React.ReactNode; className?: string }) {
  return (
    <a
      href={to}
      className={className}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        go(to);
      }}
    >
      {children}
    </a>
  );
}

const fmt = (d: string | null, opts: Intl.DateTimeFormatOptions) => (d ? new Date(d).toLocaleDateString("ko-KR", opts) : "");

function SiteHead({ go }: { go: (t: string) => void }) {
  return (
    <header className="site-head">
      <Link to="/" go={go} className="site-name">{site.name}</Link>
      <nav aria-label="사이트"><Link to="/" go={go}>글</Link><Link to="/admin" go={go}>관리</Link></nav>
    </header>
  );
}

function ListPage({ go }: { go: (t: string) => void }) {
  const { data, isLoading } = useQuery(api.posts.listPublished, {}) as { data?: PostItem[]; isLoading?: boolean };
  const posts = data ?? [];
  const [first, ...rest] = posts;
  const years = new Map<string, PostItem[]>();
  for (const p of rest) {
    const y = p.publishedAt ? String(new Date(p.publishedAt).getFullYear()) : "";
    years.set(y, [...(years.get(y) ?? []), p]);
  }
  return (
    <>
      <SiteHead go={go} />
      <main>
        {!first ? (
          <div className="empty"><h1 style={{ font: "700 1.6rem var(--serif)", color: "var(--ink)" }}>{isLoading ? "불러오는 중…" : site.emptyTitle}</h1><p>{isLoading ? "" : site.emptyBody}</p></div>
        ) : (
          <section className="feature" aria-label="최신 글">
            <div className="kicker">{fmt(first.publishedAt, { year: "numeric", month: "long", day: "numeric" })}에 씀</div>
            <h1><Link to={`/posts/${first.slug}`} go={go}>{first.title}</Link></h1>
            {first.summary && <p>{first.summary}</p>}
            <Link to={`/posts/${first.slug}`} go={go} className="btn primary">이 글 읽기</Link>
          </section>
        )}
        {rest.length > 0 && (
          <section className="archive" aria-label="지난 글">
            {[...years.entries()].map(([year, items]) => (
              <div key={year}>
                <div className="year"><h2>{year}</h2></div>
                {items.map((p) => (
                  <article className="entry" key={p.id}>
                    <time dateTime={p.publishedAt ?? ""}>{fmt(p.publishedAt, { month: "long", day: "numeric" })}</time>
                    <Link to={`/posts/${p.slug}`} go={go}>
                      <h3>{p.title}</h3>
                      {p.summary && <p>{p.summary}</p>}
                      <div className="tags">{p.tags.map((t) => <span key={t}>#{t}</span>)}</div>
                    </Link>
                  </article>
                ))}
              </div>
            ))}
          </section>
        )}
      </main>
    </>
  );
}

function PostPage({ slug, go }: { slug: string; go: (t: string) => void }) {
  const { data, isLoading } = useQuery(api.posts.getBySlug, { slug }) as { data?: FullPost | null; isLoading?: boolean };
  const { data: list } = useQuery(api.posts.listPublished, {}) as { data?: PostItem[] };
  useEffect(() => {
    document.title = data ? `${data.title} — ${site.name}` : site.name;
    return () => { document.title = site.name; };
  }, [data]);
  const idx = list ? list.findIndex((p) => p.slug === slug) : -1;
  const newer = idx > 0 ? list![idx - 1] : null;
  const older = idx >= 0 && list && idx < list.length - 1 ? list[idx + 1] : null;
  return (
    <>
      <SiteHead go={go} />
      <main>
        {isLoading && !data ? (
          <div className="empty">불러오는 중…</div>
        ) : !data ? (
          <div className="empty"><h1 style={{ font: "700 1.6rem var(--serif)", color: "var(--ink)" }}>글을 찾을 수 없습니다</h1><p><Link to="/" go={go}>목록으로 돌아가기</Link></p></div>
        ) : (
          <>
            <article className="post">
              <h1>{data.title}</h1>
              <div className="byline"><time dateTime={data.publishedAt ?? ""}>{fmt(data.publishedAt, { year: "numeric", month: "long", day: "numeric" })}</time>{data.tags.map((t) => <span key={t}>#{t}</span>)}</div>
              <div className="prose" dangerouslySetInnerHTML={{ __html: renderMarkdown(data.body) }} />
            </article>
            <nav className="adjacent" aria-label="이웃 글">
              <div>{newer && <Link to={`/posts/${newer.slug}`} go={go}><small>다음 글</small><strong>{newer.title}</strong></Link>}</div>
              <div>{older && <Link to={`/posts/${older.slug}`} go={go}><small>이전 글</small><strong>{older.title}</strong></Link>}</div>
            </nav>
          </>
        )}
      </main>
    </>
  );
}

function LoginPage({ go }: { go: (t: string) => void }) {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (mode === "signup") await auth.signUp(email, password, name || email.split("@")[0]);
      else await auth.signIn(email, password);
      const next = new URLSearchParams(window.location.search).get("next");
      go(next && next.startsWith("/") && !next.startsWith("//") ? next : "/admin");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <SiteHead go={go} />
      <form className="center" onSubmit={submit}>
        <h1>{mode === "signin" ? "운영자 로그인" : "운영자 계정 만들기"}</h1>
        {mode === "signup" && (<><label className="label" htmlFor="n">이름</label><input id="n" className="input" value={name} onChange={(e) => setName(e.target.value)} /></>)}
        <label className="label" htmlFor="e">이메일</label>
        <input id="e" className="input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <label className="label" htmlFor="p">비밀번호</label>
        <input id="p" className="input" type="password" required minLength={4} value={password} onChange={(e) => setPassword(e.target.value)} />
        {error && <p className="err" role="alert">{error}</p>}
        <p style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <button className="btn primary" disabled={busy}>{mode === "signin" ? "로그인" : "가입"}</button>
          <button type="button" className="btn quiet" onClick={() => setMode(mode === "signin" ? "signup" : "signin")}>{mode === "signin" ? "계정 만들기" : "로그인으로"}</button>
        </p>
        <p className="ok-note">가장 먼저 가입한 계정이 이 블로그의 운영자가 됩니다.</p>
      </form>
    </>
  );
}

function useGuard(go: (t: string) => void) {
  const a = useAuth() as { isAuthenticated?: boolean; user?: { id?: string }; isLoading?: boolean };
  const authed = Boolean(a.isAuthenticated && a.user?.id);
  useEffect(() => { if (!authed && !a.isLoading) go("/login"); }, [authed, a.isLoading]);
  const { data: me, error } = useQuery(api.posts.me, authed ? {} : "skip") as { data?: { isOwner: boolean }; error?: unknown };
  return { authed, isOwner: me?.isOwner, loading: authed && !me && !error };
}

function NotOwner({ go }: { go: (t: string) => void }) {
  return (
    <div className="center">
      <h1>운영자 권한이 없습니다</h1>
      <p className="ok-note">이 계정은 운영자가 아니라 글을 쓸 수 없습니다.</p>
      <button className="btn" onClick={async () => { await auth.signOut(); go("/login"); }}>로그아웃</button>
    </div>
  );
}

type TokenRow = { id: number; name: string; prefix: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null };

function McpPanel() {
  const { data } = useQuery(api.tokens.list, {}) as { data?: TokenRow[] };
  const create = useMutation(api.tokens.create);
  const revoke = useMutation(api.tokens.revoke);
  const [name, setName] = useState("Claude");
  const [fresh, setFresh] = useState("");
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState(false);
  const url = `${window.location.origin}/api/mcp`;
  const cmd = (t: string) => `claude mcp add --transport http blog ${url} --header "Authorization: Bearer ${t}"`;
  const copy = async (text: string) => { try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* 수동 복사 */ } };
  return (
    <section style={{ marginTop: 56 }} aria-label="MCP 연결">
      <h2 style={{ font: "700 1.3rem var(--serif)", margin: "0 0 8px" }}>챗봇 연결 (MCP)</h2>
      <p className="ok-note">챗봇이 글과 그림을 올려 발행하게 하려면 토큰을 만들어 MCP 클라이언트에 등록하세요. 토큰은 만들 때 한 번만 보입니다. 챗봇은 기본적으로 초안을 만들고, 요청할 때만 발행합니다.</p>
      <p className="ok-note">서버 주소: <code>{url}</code></p>
      <p className="ok-note">OAuth를 지원하는 클라이언트는 주소만 등록하면 됩니다. 처음 연결할 때 이 블로그로 이동하니 로그인한 뒤 “허용”을 누르세요. 아래 토큰은 OAuth를 지원하지 않는 클라이언트용입니다.</p>
      <div style={{ display: "flex", gap: 8, margin: "12px 0" }}>
        <input className="input" style={{ maxWidth: 240 }} aria-label="토큰 이름" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn primary" onClick={async () => { setErr(""); try { const r = (await create.mutate({ name })) as { token: string }; setFresh(r.token); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } }}>토큰 만들기</button>
      </div>
      {err && <p className="err" role="alert">{err}</p>}
      {fresh && (
        <div className="note">
          <b>지금 복사하세요. 다시 볼 수 없습니다.</b>
          <p className="pre" style={{ wordBreak: "break-all" }}><code>{fresh}</code></p>
          <p className="ok-note">Claude Code에서 연결하려면:</p>
          <p className="pre" style={{ wordBreak: "break-all" }}><code>{cmd(fresh)}</code></p>
          <div className="row"><button className="btn primary sm" onClick={() => copy(cmd(fresh))}>{copied ? "복사됨" : "명령 복사"}</button><button className="btn sm" onClick={() => setFresh("")}>닫기</button></div>
        </div>
      )}
      {(data ?? []).map((t) => (
        <div className="row-item" key={t.id} style={{ gridTemplateColumns: "1fr auto auto" }}>
          <div><h2 style={{ fontSize: "1rem" }}>{t.name}</h2><small>{t.prefix}… · 만든 날 {fmt(t.createdAt, { month: "long", day: "numeric" })} · {t.lastUsedAt ? `마지막 사용 ${fmt(t.lastUsedAt, { month: "long", day: "numeric" })}` : "사용 기록 없음"}</small></div>
          <span className={`status ${t.revokedAt ? "" : "live"}`}>{t.revokedAt ? "폐기됨" : "사용 중"}</span>
          {!t.revokedAt ? <button className="btn sm" onClick={() => { if (confirm("이 토큰을 폐기할까요? 이 토큰을 쓰는 챗봇은 더 이상 글을 올릴 수 없습니다.")) void revoke.mutate({ id: t.id }); }}>폐기</button> : <span />}
        </div>
      ))}
    </section>
  );
}

function OAuthAuthorizePage({ go }: { go: (t: string) => void }) {
  const q = new URLSearchParams(window.location.search);
  const clientId = q.get("client_id") ?? "";
  const redirectUri = q.get("redirect_uri") ?? "";
  const challenge = q.get("code_challenge") ?? "";
  const state = q.get("state") ?? undefined;
  const a = useAuth() as { isAuthenticated?: boolean; user?: { id?: string }; isLoading?: boolean };
  const authed = Boolean(a.isAuthenticated && a.user?.id);
  useEffect(() => { if (!authed && !a.isLoading) go(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`); }, [authed, a.isLoading]);
  const { data: info, error } = useQuery(api.oauth.client, authed && clientId ? { clientId } : "skip") as { data?: { name: string; redirectUris: string[] } | null; error?: unknown };
  const approve = useMutation(api.oauth.approve);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  if (!authed) return null;
  const invalid = !clientId || !redirectUri || q.get("response_type") !== "code" || q.get("code_challenge_method") !== "S256" || !challenge;
  const host = (() => { try { return new URL(redirectUri).host || redirectUri; } catch { return redirectUri; } })();
  return (
    <div className="center">
      <h1>챗봇 연결 허용</h1>
      {invalid ? (
        <p className="err" role="alert">잘못된 연결 요청입니다. 클라이언트에서 다시 시도하세요.</p>
      ) : error ? (
        <p className="err" role="alert">운영자 계정으로 로그인해야 허용할 수 있습니다.</p>
      ) : info === null ? (
        <p className="err" role="alert">등록되지 않은 클라이언트입니다.</p>
      ) : !info ? (
        <p className="ok-note">확인 중…</p>
      ) : (
        <>
          <p><b>{info.name}</b> 이(가) 이 블로그에 글과 그림을 올리고 발행할 수 있도록 허용할까요?</p>
          <p className="ok-note">허용하면 <code>{host}</code> 로 돌아가 연결이 완료됩니다. 허용한 연결은 /admin 의 “챗봇 연결”에서 언제든 폐기할 수 있습니다. 본인이 방금 시작한 연결이 아니면 거절하세요.</p>
          {err && <p className="err" role="alert">{err}</p>}
          <p style={{ display: "flex", gap: 8 }}>
            <button className="btn primary" disabled={busy} onClick={async () => {
              setBusy(true); setErr("");
              try { const r = (await approve.mutate({ clientId, redirectUri, codeChallenge: challenge, state })) as { redirect: string }; window.location.href = r.redirect; }
              catch (e) { setErr(e instanceof Error ? e.message : String(e)); setBusy(false); }
            }}>허용</button>
            <button className="btn" onClick={() => { try { const u = new URL(redirectUri); u.searchParams.set("error", "access_denied"); if (state) u.searchParams.set("state", state); window.location.href = u.toString(); } catch { go("/admin"); } }}>거절</button>
          </p>
        </>
      )}
    </div>
  );
}

const MIN_PASSWORD = 4; // gencow/auth.ts의 minPasswordLength와 같아야 한다

function AccountPanel() {
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    if (next.length < MIN_PASSWORD) return setMsg({ ok: false, text: `새 비밀번호는 ${MIN_PASSWORD}자 이상이어야 합니다.` });
    if (next !== again) return setMsg({ ok: false, text: "새 비밀번호 확인이 일치하지 않습니다." });
    if (next === cur) return setMsg({ ok: false, text: "현재 비밀번호와 다른 값을 입력하세요." });
    setBusy(true);
    try {
      const sessionToken = auth.store.getSessionToken();
      if (!sessionToken) throw new Error("다시 로그인한 뒤 시도하세요.");
      const res = await fetch(`${baseUrl}/api/auth/change-password`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${sessionToken}` },
        body: JSON.stringify({ currentPassword: cur, newPassword: next, revokeOtherSessions: true }),
      });
      if (res.status === 429) throw new Error("시도가 너무 많습니다. 잠시 뒤 다시 시도하세요.");
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { code?: string };
        throw new Error(body.code === "INVALID_PASSWORD" ? "현재 비밀번호가 맞지 않습니다." : body.code === "PASSWORD_TOO_SHORT" ? `새 비밀번호는 ${MIN_PASSWORD}자 이상이어야 합니다.` : "비밀번호를 바꾸지 못했습니다. 다시 시도하세요.");
      }
      setCur(""); setNext(""); setAgain("");
      setMsg({ ok: true, text: "비밀번호를 바꿨습니다. 다른 기기의 로그인은 모두 해제됩니다." });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section style={{ marginTop: 56 }} aria-label="계정">
      <h2 style={{ font: "700 1.3rem var(--serif)", margin: "0 0 8px" }}>비밀번호 변경</h2>
      <form onSubmit={submit} style={{ maxWidth: 360 }}>
        <label className="label" htmlFor="pw-cur">현재 비밀번호</label>
        <input id="pw-cur" className="input" type="password" autoComplete="current-password" required value={cur} onChange={(e) => setCur(e.target.value)} />
        <label className="label" htmlFor="pw-new">새 비밀번호</label>
        <input id="pw-new" className="input" type="password" autoComplete="new-password" required minLength={MIN_PASSWORD} value={next} onChange={(e) => setNext(e.target.value)} />
        <label className="label" htmlFor="pw-again">새 비밀번호 확인</label>
        <input id="pw-again" className="input" type="password" autoComplete="new-password" required value={again} onChange={(e) => setAgain(e.target.value)} />
        {msg && <p className={msg.ok ? "ok-note" : "err"} role={msg.ok ? "status" : "alert"}>{msg.text}</p>}
        <p><button className="btn primary" disabled={busy}>{busy ? "변경 중…" : "비밀번호 변경"}</button></p>
      </form>
      <p className="ok-note">변경해도 챗봇 연결(API 토큰, OAuth 허용)은 그대로 유지됩니다. 끊으려면 위 목록에서 폐기하세요.</p>
    </section>
  );
}

function AdminPage({ go }: { go: (t: string) => void }) {
  const g = useGuard(go);
  const { data } = useQuery(api.posts.adminList, g.isOwner ? {} : "skip") as { data?: AdminItem[] };
  const create = useMutation(api.posts.create);
  const unpublish = useMutation(api.posts.unpublish);
  const remove = useMutation(api.posts.remove);
  const [err, setErr] = useState("");
  if (!g.authed || g.loading) return null;
  if (!g.isOwner) return <NotOwner go={go} />;
  const run = async (fn: () => Promise<unknown>) => { setErr(""); try { await fn(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } };
  return (
    <main className="admin">
      <div className="admin-head">
        <h1>내 글</h1>
        <div className="row-actions">
          <Link to="/" go={go} className="btn quiet sm">블로그 보기</Link>
          <button className="btn quiet sm" onClick={async () => { await auth.signOut(); go("/login"); }}>로그아웃</button>
          <button className="btn primary" onClick={() => run(async () => { const r = (await create.mutate({})) as { id: number }; go(`/admin/posts/${r.id}`); })}>새 글</button>
        </div>
      </div>
      {err && <p className="err" role="alert">{err}</p>}
      {(data ?? []).length === 0 && <p className="ok-note">아직 글이 없습니다. “새 글”로 시작하세요.</p>}
      {(data ?? []).map((p) => (
        <div className="row-item" key={p.id}>
          <div><h2><Link to={`/admin/posts/${p.id}`} go={go}>{p.title || "(제목 없음)"}</Link></h2><small>수정 {fmt(p.updatedAt, { month: "long", day: "numeric" })} · /{p.slug}</small></div>
          <span className={`status ${p.status === "published" ? "live" : ""}`}>{p.status === "published" ? "발행됨" : "초안"}</span>
          <div className="row-actions">
            <Link to={`/admin/posts/${p.id}`} go={go} className="btn sm">편집</Link>
            {p.status === "published" && <button className="btn sm" onClick={() => run(() => unpublish.mutate({ id: p.id }))}>초안으로</button>}
            <button className="btn sm" onClick={() => { if (confirm("이 글을 삭제할까요? 되돌릴 수 없습니다.")) void run(() => remove.mutate({ id: p.id })); }}>삭제</button>
          </div>
        </div>
      ))}
      <McpPanel />
      <AccountPanel />
    </main>
  );
}

type Suggestion = { kind: string; text: string };
const KIND_LABEL: Record<string, string> = { summary: "요약 제안", tags: "태그 제안", improve: "개선 제안" };

function EditorPage({ id, go }: { id: number; go: (t: string) => void }) {
  const g = useGuard(go);
  const { data: post } = useQuery(api.posts.adminGet, g.isOwner ? { id } : "skip") as { data?: EditPost | null };
  const save = useMutation(api.posts.save);
  const publish = useMutation(api.posts.publish);
  const suggest = useMutation(api.ai.suggest);
  const uploadImage = useMutation(api.images.upload);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [imgBusy, setImgBusy] = useState(0);
  const [imgErr, setImgErr] = useState("");
  const [form, setForm] = useState<{ title: string; body: string; slug: string; summary: string; tags: string } | null>(null);
  const [saveState, setSaveState] = useState<"saved" | "saving" | "failed">("saved");
  const [saveErr, setSaveErr] = useState("");
  const [status, setStatus] = useState("draft");
  const [preview, setPreview] = useState(false);
  const [aiBusy, setAiBusy] = useState("");
  const [aiErr, setAiErr] = useState("");
  const [notes, setNotes] = useState<Suggestion[]>([]);
  const dirty = useRef(false);
  const latest = useRef(form);
  latest.current = form;

  useEffect(() => {
    if (post && !form) {
      setForm({ title: post.title, body: post.body, slug: post.slug, summary: post.summary ?? "", tags: post.tags.join(", ") });
      setStatus(post.status);
    }
  }, [post]);

  const doSave = async () => {
    const f = latest.current;
    if (!f) return false;
    setSaveState("saving");
    try {
      const r = (await save.mutate({ id, title: f.title, body: f.body, slug: f.slug, summary: f.summary, tags: f.tags.split(",").map((t) => t.trim()).filter(Boolean) })) as { slug: string };
      dirty.current = false;
      setSaveErr("");
      setSaveState("saved");
      if (r.slug !== f.slug) setForm((cur) => (cur ? { ...cur, slug: r.slug } : cur));
      return true;
    } catch (e) {
      setSaveErr(e instanceof Error ? e.message : String(e));
      setSaveState("failed");
      return false;
    }
  };

  useEffect(() => {
    if (!dirty.current) return;
    const t = setTimeout(() => void doSave(), 1200);
    return () => clearTimeout(t);
  }, [form]);

  if (!g.authed || g.loading) return null;
  if (!g.isOwner) return <NotOwner go={go} />;
  if (post === null) return <div className="center"><h1>글을 찾을 수 없습니다</h1><Link to="/admin" go={go}>내 글로</Link></div>;
  if (!form) return null;

  const edit = (patch: Partial<typeof form>) => { dirty.current = true; setSaveState("saving"); setForm({ ...form, ...patch }); };
  const missing = !form.title.trim() ? "제목을 입력하세요" : !form.slug.trim() ? "주소(slug)를 입력하세요" : !form.body.trim() ? "본문을 입력하세요" : "";
  const doPublish = async () => {
    if (!(await doSave())) return;
    try { await publish.mutate({ id }); setStatus("published"); } catch (e) { setSaveErr(e instanceof Error ? e.message : String(e)); setSaveState("failed"); }
  };
  const ask = async (kind: string) => {
    setAiBusy(kind); setAiErr("");
    try {
      const r = (await suggest.mutate({ kind, title: form.title, body: form.body })) as Suggestion;
      setNotes((n) => [r, ...n.filter((x) => x.kind !== kind)]);
    } catch {
      setAiErr("제안을 가져오지 못했습니다. 다시 시도해 주세요. 글쓰기는 계속할 수 있습니다.");
    } finally { setAiBusy(""); }
  };
  const apply = (n: Suggestion) => {
    if (n.kind === "summary") edit({ summary: n.text });
    else if (n.kind === "tags") edit({ tags: n.text.replace(/#/g, "") });
    setNotes((all) => all.filter((x) => x !== n));
  };
  const insertImages = async (files: File[]) => {
    const imgs = files.filter((f) => f.type.startsWith("image/"));
    if (!imgs.length) return;
    setImgErr("");
    for (const file of imgs) {
      setImgBusy((n) => n + 1);
      try {
        const r = (await uploadImage.mutate({ file })) as { url: string };
        const alt = (file.name || "이미지").replace(/\.[^.]+$/, "").replace(/[\[\]]/g, "");
        const md = `\n![${alt}](${r.url})\n`;
        const f = latest.current;
        if (!f) continue;
        const el = bodyRef.current;
        const pos = el ? el.selectionEnd : f.body.length;
        dirty.current = true;
        setSaveState("saving");
        setForm({ ...f, body: f.body.slice(0, pos) + md + f.body.slice(pos) });
      } catch (e) {
        setImgErr(`${file.name || "이미지"}: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        setImgBusy((n) => n - 1);
      }
    }
  };
  const stateText = saveState === "saving" ? "저장 중" : saveState === "failed" ? "저장 안 됨" : "저장됨";

  return (
    <>
      <div className="bar">
        <div className="left">
          <Link to="/admin" go={go} className="btn quiet sm">내 글</Link>
          <span className={`state ${saveState === "failed" ? "bad" : saveState === "saving" ? "busy" : ""}`} role="status">{status === "published" ? "발행됨" : "초안"}, {stateText}</span>
          {saveState === "failed" && <button className="btn sm" onClick={() => void doSave()}>다시 시도</button>}
        </div>
        <div className="right">
          <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => { void insertImages([...(e.target.files ?? [])]); e.target.value = ""; }} />
          <button className="btn" disabled={imgBusy > 0} onClick={() => fileRef.current?.click()}>{imgBusy > 0 ? "올리는 중…" : "이미지"}</button>
          <button className="btn" onClick={() => setPreview(!preview)}>{preview ? "편집" : "미리보기"}</button>
          <button className="btn primary" disabled={Boolean(missing)} title={missing} onClick={doPublish}>{status === "published" ? "저장·반영" : "발행"}</button>
        </div>
      </div>
      {status === "published" && <div className="banner">발행된 글입니다. 저장하면 공개 글에 바로 반영됩니다.</div>}
      {(missing || saveErr) && <div className="banner" role="alert">{saveErr || `발행하려면: ${missing}`}</div>}
      <div className="editor">
        <div className="canvas">
          {preview ? (
            <article><h1 className="field-title" style={{ margin: "0 0 20px" }}>{form.title}</h1><div className="prose" dangerouslySetInnerHTML={{ __html: renderMarkdown(form.body) }} /></article>
          ) : (
            <>
              <textarea className="field-title" aria-label="제목" rows={2} placeholder="제목" value={form.title} onChange={(e) => edit({ title: e.target.value.replace(/\n/g, " ") })} />
              <textarea
                ref={bodyRef}
                className="field-body"
                aria-label="본문(마크다운)"
                placeholder="마크다운으로 쓰세요. 이미지는 붙여넣기, 끌어다 놓기, 또는 위의 ‘이미지’ 버튼으로 넣을 수 있습니다."
                value={form.body}
                onChange={(e) => edit({ body: e.target.value })}
                onPaste={(e) => { const fs = [...e.clipboardData.files]; if (fs.some((f) => f.type.startsWith("image/"))) { e.preventDefault(); void insertImages(fs); } }}
                onDrop={(e) => { const fs = [...e.dataTransfer.files]; if (fs.some((f) => f.type.startsWith("image/"))) { e.preventDefault(); void insertImages(fs); } }}
                onDragOver={(e) => e.preventDefault()}
              />
              {imgErr && <p className="err" role="alert">{imgErr}</p>}
            </>
          )}
        </div>
        <aside className="rail" aria-label="글 정보와 AI 제안">
          <section>
            <h2>글 정보</h2>
            <label className="label" htmlFor="slug">주소(slug)</label>
            <input className="input" id="slug" value={form.slug} onChange={(e) => edit({ slug: e.target.value })} />
            <label className="label" htmlFor="tags">태그 (쉼표로 구분)</label>
            <input className="input" id="tags" value={form.tags} onChange={(e) => edit({ tags: e.target.value })} />
            <label className="label" htmlFor="sum">요약</label>
            <textarea className="input" id="sum" rows={3} value={form.summary} onChange={(e) => edit({ summary: e.target.value })} />
          </section>
          <section>
            <h2>AI 제안</h2>
            <div className="ai-actions">
              {Object.entries(KIND_LABEL).map(([k, label]) => (<button key={k} className="btn sm" disabled={Boolean(aiBusy)} onClick={() => void ask(k)}>{aiBusy === k ? "생각 중…" : label}</button>))}
            </div>
            {aiErr && <p className="err" role="alert">{aiErr}</p>}
            {notes.map((n) => (
              <div className="note" key={n.kind}>
                <b>{KIND_LABEL[n.kind]}</b>
                <p className="pre">{n.text}</p>
                <div className="row">{n.kind !== "improve" && <button className="btn primary sm" onClick={() => apply(n)}>반영</button>}<button className="btn sm" onClick={() => setNotes((all) => all.filter((x) => x !== n))}>닫기</button></div>
              </div>
            ))}
            <p style={{ color: "var(--mute)", margin: 0 }}>반영을 누르기 전에는 본문과 요약이 바뀌지 않습니다.</p>
          </section>
        </aside>
      </div>
    </>
  );
}

export default function App() {
  const { path, go } = useRoute();
  if (path === "/login") return <LoginPage go={go} />;
  if (path === "/oauth/authorize") return <OAuthAuthorizePage go={go} />;
  const edit = path.match(/^\/admin\/posts\/(\d+)\/?$/);
  if (edit) return <EditorPage id={Number(edit[1])} go={go} />;
  if (path.replace(/\/$/, "") === "/admin") return <AdminPage go={go} />;
  const post = path.match(/^\/posts\/([^/]+)\/?$/);
  if (post) return <PostPage slug={decodeURIComponent(post[1])} go={go} />;
  return <ListPage go={go} />;
}

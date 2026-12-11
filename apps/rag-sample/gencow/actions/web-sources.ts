/**
 * gencow/actions/web-sources.ts — 웹 자료의 액션.
 * 읽기는 수집 작업(lib/web/collect.ts)이 한다. 여기서는 옵션을 저장하고, 쪽을 고르고, 다시 읽기를 시작하고, 확인을 받는다.
 * 앱이 확인하는 것은 시작 주소의 형식뿐이다. 접속은 Cloudflare `/crawl`이 한다(앱 서버에서 바깥 주소에 접속하지 않는다. I9, S14).
 */
import { and, asc, count, eq, ilike, ne, or, sql, type SQL } from "drizzle-orm";
import { agents, documents, sources } from "../schema";
import { agentCharLimit } from "../lib/char-limit";
import { TITLE_MAX, WEB_DEPTH_MAX, WEB_MAX_PAGES, WEB_PAGE_TAB_SIZE, WEB_RULES_MAX, WEB_URL_MAX } from "../constants";
import { AppError, invalid, notFound } from "../lib/errors";
import { webEnabled } from "../lib/features";
import { cleanName, iso } from "../lib/pure";
import { enqueueIngest, refreshSource } from "../lib/ingest";
import { applyRun, cancelRun, discardStaged, enqueueWeb, excludePage, hasPending, nextKind, pageRows, publicState, reasonText, startRun, WEB_ERROR_TEXT, type WebConfig } from "../lib/web/collect";
import { cleanRules, shortUrl, startUrlOf } from "../lib/web/links";
import { teamAgent } from "../lib/data/team";
import type { VerifiedAgentId } from "../lib/data/types";
import type { Ctx } from "../lib/types";
import { SOURCE_ERROR_TEXT, assertRoom, lockSource } from "./sources";
import { S, defineAction } from "./lib";

const nowOf = (ctx: Ctx) => (typeof ctx.now === "function" ? (ctx.now() as number) : Date.now());
const assertWeb = () => { if (!webEnabled()) throw new AppError("WEB_DISABLED"); };
const ONE = S.obj({ agentId: S.int(), sourceId: S.int() }, ["agentId", "sourceId"]);

/** 이 에이전트의 웹 자료 한 줄을 잠근다 */
async function lockWeb(tx: any, agentId: VerifiedAgentId, sourceId: number) {
  const s = await lockSource(tx, agentId, sourceId);
  if (s.type !== "web") throw notFound();
  return { s, cfg: s.config as WebConfig };
}
/** 읽거나 색인하는 중 */
function assertIdle(s: { status: string; config: Record<string, any> }) {
  if (s.status === "queued" || s.status === "processing" || (s.config as WebConfig).collecting) throw new AppError("SOURCE_BUSY");
}
const clipTitle = (t: string) => [...cleanName(t)].slice(0, TITLE_MAX).join("") || "웹페이지";
const readable = (s: string) => { try { return decodeURI(s); } catch { return s; } };
/** 이름을 정하지 않았을 때의 이름: 주소를 읽기 쉽게 푼 것(한글 경로가 %EC…로 보이지 않게). 풀기 전 이름으로 만든 자료도 같은 주소의 기본 이름으로 본다 */
const defaultTitle = (url: string) => clipTitle(readable(shortUrl(url)));
const isDefaultTitle = (title: string, url: string) => title === defaultTitle(url) || title === clipTitle(shortUrl(url));

defineAction({
  name: "web_discover", kind: "write", verb: "source.write",
  input: S.obj({
    agentId: S.int(), sourceId: S.int(), mode: S.enm(["page", "crawl"]), url: S.str({ maxLength: WEB_URL_MAX }),
    include: S.arr(S.str({ maxLength: WEB_URL_MAX }), { maxItems: WEB_RULES_MAX }), exclude: S.arr(S.str({ maxLength: WEB_URL_MAX }), { maxItems: WEB_RULES_MAX }),
    includeQuery: S.bool(), render: S.enm(["auto", "always"]), depth: S.int({ minimum: 1, maximum: WEB_DEPTH_MAX }),
  }, ["agentId", "mode", "url", "include", "exclude", "includeQuery", "render"]),
  async handler(ctx, actor, i: { agentId: number; sourceId?: number; mode: "page" | "crawl"; url: string; include: string[]; exclude: string[]; includeQuery: boolean; render: "auto" | "always"; depth?: number }) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "source.write");
    assertWeb();
    const url = startUrlOf(i.url);
    if (!url) throw new AppError("URL_NOT_ALLOWED");
    const options: WebConfig = { mode: i.mode, url, include: cleanRules(i.include), exclude: cleanRules(i.exclude), includeQuery: i.includeQuery, render: i.render, depth: i.mode === "crawl" && i.depth ? i.depth : null };
    const at = nowOf(ctx), now = new Date(at);
    const sourceId: number = await ctx.db.transaction(async (tx: any) => {
      const [agent] = await tx.select({ deletedAt: agents.deletedAt }).from(agents).where(eq(agents.id, id)).for("no key update");
      if (!agent || agent.deletedAt) throw notFound();
      if (i.sourceId === undefined) {
        await assertRoom(tx, id);
        const [s] = await tx.insert(sources).values({ agentId: id, type: "web", title: defaultTitle(url), config: options, createdBy: actor.userId, createdAt: now, updatedAt: now }).returning({ id: sources.id });
        await startRun(tx, { id: s.id, config: options }, "discover", now);
        return s.id as number;
      }
      const { s, cfg } = await lockWeb(tx, id, i.sourceId);
      assertIdle(s);
      // 이름을 바꾸지 않았으면 새 시작 주소를 따른다. 앞의 선택은 같은 주소의 쪽에 이어진다
      if (isDefaultTitle(s.title, cfg.url)) await tx.update(sources).set({ title: defaultTitle(url) }).where(eq(sources.id, s.id));
      await startRun(tx, { id: s.id, config: { ...cfg, ...options } }, "discover", now);
      return s.id;
    });
    await enqueueWeb(ctx.db, ctx.scheduler, id, sourceId, "discover", at);
    return { sourceId };
  },
});

// ── 쪽 보기 ──────────────────────────────
const field = (name: string) => sql<string | null>`${documents.fetchMeta}->>${sql.raw(`'${name}'`)}`;
/** 도는 수집이 만든 줄은 적용하기 전까지 보이지 않는다 */
const visible = sql`coalesce(${documents.fetchMeta}->>'fresh', '') <> 'true' and ${documents.fetchState} is not null`;
const TAB_SQL = {
  ok: sql`${documents.fetchState} in ('ok','partial')`,
  excluded: sql`${documents.fetchState} = 'excluded'`,
  failed: sql`${documents.fetchState} not in ('ok','partial','excluded')`,
} satisfies Record<string, SQL>;
type Tab = keyof typeof TAB_SQL;
type Item = { id: number; url: string | null; title: string; status: string; fetchState: string | null; errorCode: string | null; hasContent: boolean; selected: string | null; excludedBy: string | null; readState: string | null; chars: string | null; lastReason: string | null; missing: string | null; refetch: string | null };

function stateText(r: Item): string {
  if (r.fetchState === "excluded") return r.excludedBy === "rule" ? "넣을·뺄 경로 규칙으로 뺐습니다" : "직접 뺐습니다";
  if (r.fetchState !== "ok" && r.fetchState !== "partial") return reasonText(r.fetchState!);
  if (r.refetch === "true" && !r.hasContent) return "다시 읽는 중입니다";
  if (r.status === "failed") return `색인하지 못했습니다. ${SOURCE_ERROR_TEXT[r.errorCode ?? ""] ?? "다시 읽어 주세요"}`;
  if (r.missing === "true") return "이번에 읽은 목록에 없었지만 지우지 않았습니다. 필요 없으면 빼 주세요";
  if (r.lastReason === "partial") return "이번에는 일부만 읽혀 전에 읽은 내용을 씁니다";
  if (r.lastReason) return `이번에는 읽지 못해 전에 읽은 내용을 씁니다. ${reasonText(r.lastReason)}`;
  return r.fetchState === "partial" ? "일부만 읽었습니다" : "읽었습니다";
}

defineAction({
  name: "web_pages", kind: "read", verb: "agent.read",
  input: S.obj({ agentId: S.int(), sourceId: S.int(), tab: S.enm(Object.keys(TAB_SQL)), q: S.str({ maxLength: WEB_URL_MAX }), page: S.int({ minimum: 1, maximum: 100_000 }) }, ["agentId", "sourceId", "tab"]),
  async handler(ctx, actor, i: { agentId: number; sourceId: number; tab: Tab; q?: string; page?: number }) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "agent.read");
    const [s] = await ctx.db.select().from(sources).where(and(eq(sources.id, i.sourceId), eq(sources.agentId, id), eq(sources.type, "web"))).limit(1);
    if (!s) throw notFound();
    const cfg = s.config as WebConfig, page = i.page ?? 1;
    const mine = and(eq(documents.agentId, id), eq(documents.sourceId, s.id), visible);
    const q = cleanName(i.q ?? ""), like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
    // 주소는 퍼센트 부호로 저장돼 있다. 한글 경로도 찾도록 부호로 바꾼 글로도 본다
    const encoded = `%${encodeURI(q.toWellFormed()).replace(/[\\%_]/g, "\\$&")}%`;
    const where = and(mine, TAB_SQL[i.tab], q ? or(ilike(documents.url, like), ilike(documents.url, encoded), ilike(documents.title, like)) : undefined);
    const rows: Item[] = await ctx.db.select({
      id: documents.id, url: documents.url, title: documents.title, status: documents.status, fetchState: documents.fetchState, errorCode: documents.errorCode,
      hasContent: sql<boolean>`${documents.content} is not null`, selected: field("selected"), excludedBy: field("excludedBy"), readState: field("readState"), chars: field("chars"),
      lastReason: field("lastReason"), missing: field("missing"), refetch: field("refetch"),
    }).from(documents).where(where).orderBy(asc(documents.url), asc(documents.id)).limit(WEB_PAGE_TAB_SIZE).offset((page - 1) * WEB_PAGE_TAB_SIZE);
    const [{ n: total }] = await ctx.db.select({ n: count() }).from(documents).where(where);
    const tabCount = (t: Tab) => sql<number>`count(*) filter (where ${TAB_SQL[t]})::int`;
    const [tabs] = await ctx.db.select({
      ok: tabCount("ok"), failed: tabCount("failed"), excluded: tabCount("excluded"),
      selectedChars: sql<number>`coalesce(sum((${documents.fetchMeta}->>'chars')::int) filter (where ${documents.fetchState} <> 'excluded' and ${documents.fetchMeta}->>'selected' = 'true'), 0)::int`,
    }).from(documents).where(mine);
    const [used] = await ctx.db.select({ n: sql<number>`coalesce(sum(${sources.charCount}), 0)::int` }).from(sources).where(eq(sources.agentId, id));
    return {
      items: rows.map((r) => {
        const selected = r.fetchState !== "excluded" && r.selected === "true";
        return {
          documentId: r.id, url: r.url ?? "", title: r.title, fetchState: publicState(r.fetchState!), stateText: stateText(r),
          partial: r.readState === "partial", charCount: Number(r.chars ?? 0), selected,
          // 못 읽는 쪽과 규칙으로 빠진 쪽은 고를 수 없다
          selectable: r.excludedBy !== "rule" && (selected || !!r.readState),
        };
      }),
      total: Number(total), page, pageSize: WEB_PAGE_TAB_SIZE,
      tabs: { ok: Number(tabs.ok), failed: Number(tabs.failed), excluded: Number(tabs.excluded) },
      config: { mode: cfg.mode, url: cfg.url, include: cfg.include ?? [], exclude: cfg.exclude ?? [], includeQuery: !!cfg.includeQuery, render: cfg.render ?? "auto", depth: cfg.depth ?? null },
      progress: {
        status: s.status, discovering: !!cfg.collecting, read: cfg.progress?.read ?? 0, found: cfg.progress?.found ?? 0, capped: !!cfg.progress?.capped,
        code: cfg.lastCode ?? null, error: s.error, errorText: s.error ? WEB_ERROR_TEXT[s.error] ?? SOURCE_ERROR_TEXT[s.error] ?? "읽지 못했습니다. 다시 읽어 주세요" : null,
      },
      confirm: cfg.confirm ? { lost: cfg.confirm.lost, message: `${cfg.confirm.lost}쪽이 실패하거나 사라졌습니다. 적용할까요?` } : null,
      selectedChars: Number(tabs.selectedChars), limits: { chars: await agentCharLimit(ctx.db), used: Number(used?.n ?? 0) }, lastSyncedAt: iso(s.lastSyncedAt),
    };
  },
});

// ── 고르기 ───────────────────────────────
const PICK_MAX = WEB_MAX_PAGES * 5;
defineAction({
  name: "web_select", kind: "write", verb: "source.write",
  input: S.obj({ agentId: S.int(), sourceId: S.int(), include: S.arr(S.int(), { maxItems: PICK_MAX }), exclude: S.arr(S.int(), { maxItems: PICK_MAX }) }, ["agentId", "sourceId", "include", "exclude"]),
  async handler(ctx, actor, i: { agentId: number; sourceId: number; include: number[]; exclude: number[] }) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "source.write");
    const at = nowOf(ctx), now = new Date(at);
    const include = new Set(i.include), exclude = new Set(i.exclude);
    const refetch: boolean = await ctx.db.transaction(async (tx: any) => {
      await tx.select({ id: agents.id }).from(agents).where(eq(agents.id, id)).for("no key update");
      const { s, cfg } = await lockWeb(tx, id, i.sourceId);
      assertIdle(s);
      if (cfg.confirm) throw new AppError("SOURCE_BUSY", "다시 읽은 결과를 적용할지 먼저 정해 주세요.");
      if (!cfg.reviewed && !cfg.awaitingReview) throw invalid("쪽 찾기가 끝난 뒤에 고를 수 있습니다.");
      const rows = (await pageRows(tx, s.id)).filter((r) => !r.meta.fresh && r.fetchState);
      const known = new Set(rows.map((r) => r.id));
      for (const wanted of [...include, ...exclude]) if (!known.has(wanted)) throw notFound();

      // 말하지 않은 쪽은 지금의 선택을 그대로 둔다. 둘 다에 있으면 뺀다
      const picks = rows.map((r) => {
        const was = r.fetchState !== "excluded" && !!r.meta.selected, asked = include.has(r.id) && !exclude.has(r.id);
        if (asked && (r.meta.excludedBy === "rule" || !(was || r.meta.readState))) throw invalid("읽지 못한 쪽과 규칙으로 뺀 쪽은 고를 수 없습니다.");
        return { r, was, asked, selected: exclude.has(r.id) ? false : asked || was };
      });
      // : 새로 색인할 쪽이 있으면 넘치지 않는지 먼저 본다. 마지막 판정은 색인이 한다
      if (picks.some((p) => p.selected && (!p.was || !!cfg.awaitingReview))) {
        const [other] = await tx.select({ n: sql<number>`coalesce(sum(${documents.charCount}), 0)::int` }).from(documents).where(and(eq(documents.agentId, id), ne(documents.sourceId, s.id)));
        const charTotal = Number(other?.n ?? 0) + picks.reduce((n, p) => n + (p.selected ? p.r.meta.chars ?? p.r.charCount : 0), 0);
        const chars = await agentCharLimit(tx);
        if (charTotal > chars) throw new AppError("QUOTA_EXCEEDED", undefined, { charTotal, limits: { chars } });
      }

      let needsRead = false;
      for (const { r, was, asked, selected } of picks) {
        if (!selected) { // 고르지 않은 쪽의 글은 남기지 않는다. 조각도 이 트랜잭션에서 지운다
          if (r.meta.excludedBy !== "rule" && (was || r.hasContent)) await excludePage(tx, r, "user", now);
          continue;
        }
        const keep = { ...r.meta, selected: true, excludedBy: null };
        if (r.hasContent) {
          const index = r.status !== "ready" || !!r.meta.dirty;
          await tx.update(documents).set({
            fetchState: r.meta.readState ?? "ok", fetchMeta: { ...keep, refetch: false, dirty: false },
            ...(index ? { status: "pending", attempts: 0, errorCode: null, updatedAt: now } : {}),
          }).where(eq(documents.id, r.id));
        } else if (asked || !was) { // 글을 지운 쪽을 다시 넣었다: 새로 읽어야 색인할 수 있다
          needsRead = true;
          await tx.update(documents).set({ fetchState: r.meta.readState ?? "ok", fetchMeta: { ...keep, refetch: true }, status: "skipped", errorCode: null, updatedAt: now }).where(eq(documents.id, r.id));
        }
      }
      const config: WebConfig = { ...cfg, reviewed: true, awaitingReview: false };
      if (needsRead) {
        assertWeb();
        await startRun(tx, { id: s.id, config }, "refetch", now);
      } else {
        await tx.update(sources).set({ config, updatedAt: now }).where(eq(sources.id, s.id));
        await refreshSource(tx, s.id, now);
      }
      return needsRead;
    });
    if (await hasPending(ctx.db, i.sourceId)) await enqueueIngest(ctx.db, ctx.scheduler, id, i.sourceId, at);
    if (refetch) await enqueueWeb(ctx.db, ctx.scheduler, id, i.sourceId, "refetch", at);
    return { ok: true };
  },
});

// ── 다시 읽기 ────────────────────────────
defineAction({
  name: "web_resync", kind: "write", verb: "source.write", input: ONE,
  async handler(ctx, actor, i) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "source.write");
    assertWeb();
    const at = nowOf(ctx);
    const kind = await ctx.db.transaction(async (tx: any) => {
      const { s, cfg } = await lockWeb(tx, id, i.sourceId);
      assertIdle(s);
      const next = nextKind(cfg);
      await startRun(tx, s, next, new Date(at));
      return next;
    });
    await enqueueWeb(ctx.db, ctx.scheduler, id, i.sourceId, kind, at);
    return { ok: true };
  },
});

// ── 읽는 중 취소 ────────────────────────────
defineAction({
  name: "web_cancel", kind: "write", verb: "source.write", input: ONE,
  async handler(ctx, actor, i) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "source.write");
    assertWeb();
    const now = new Date(nowOf(ctx));
    await ctx.db.transaction(async (tx: any) => {
      const { s, cfg } = await lockWeb(tx, id, i.sourceId);
      if (!cfg.collecting) throw new AppError("CONFLICT", s.status === "queued" || s.status === "processing" ? "쪽을 읽는 중일 때만 취소할 수 있습니다." : "읽고 있지 않습니다.");
      await cancelRun(tx, s.id, now);
    });
    return { ok: true };
  },
});

defineAction({
  name: "web_resync_confirm", kind: "write", verb: "source.write",
  input: S.obj({ agentId: S.int(), sourceId: S.int(), apply: S.bool() }, ["agentId", "sourceId", "apply"]),
  async handler(ctx, actor, i: { agentId: number; sourceId: number; apply: boolean }) {
    const { id } = await teamAgent(ctx, actor, i.agentId, "source.write");
    assertWeb();
    const at = nowOf(ctx), now = new Date(at);
    await ctx.db.transaction(async (tx: any) => {
      const { s, cfg } = await lockWeb(tx, id, i.sourceId);
      assertIdle(s);
      if (!cfg.confirm) throw new AppError("CONFLICT", "확인할 내용이 없습니다.");
      if (i.apply) return applyRun(tx, s.id, cfg.confirm.kind, now);
      await discardStaged(tx, s.id);
      await tx.update(sources).set({ config: { ...cfg, confirm: null }, updatedAt: now }).where(eq(sources.id, s.id));
      await refreshSource(tx, s.id, now);
    });
    if (await hasPending(ctx.db, i.sourceId)) await enqueueIngest(ctx.db, ctx.scheduler, id, i.sourceId, at);
    return { ok: true };
  },
});

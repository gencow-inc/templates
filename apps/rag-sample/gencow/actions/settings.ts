/**
 * gencow/actions/settings.ts — 앱 설정: 이름, 게스트 검색, 앱 전체 하루 한도, 보관 기간, 에이전트당 글자 상한. 관리자만 읽고 쓴다.
 */
import { and, eq } from "drizzle-orm";
import { settings, usageDaily } from "../schema";
import { AGENT_CHAR_LIMIT_MAX, AGENT_CHAR_LIMIT_MIN, DAILY_LIMIT_MAX, MAX_AGENT_CHARS, ORG_NAME_MAX, RETENTION_DAYS_MAX } from "../constants";
import { audit } from "../lib/audit";
import { appSettings } from "../lib/data/team";
import { invalid } from "../lib/errors";
import { charLength, cleanName } from "../lib/pure";
import { APP_ROW, today } from "../lib/quota";
import { auditActor, type Ctx } from "../lib/types";
import { S, defineAction } from "./lib";

type Patch = { orgName?: string; guestEnabled?: boolean; dailyAnswerLimit?: number | null; retentionDays?: number | null; agentCharLimit?: number | null };
/** 행이 아직 없을 때의 값(schema.ts의 기본값과 같다) */
const DEFAULTS = { orgName: "", guestEnabled: true, dailyAnswerLimit: null, retentionDays: null, agentCharLimit: null };
const FIELDS = Object.keys(DEFAULTS) as (keyof typeof DEFAULTS)[];

async function view(ctx: Ctx) {
  const s = await appSettings(ctx);
  const [use] = await ctx.db.select({ answers: usageDaily.answers }).from(usageDaily).where(and(eq(usageDaily.agentId, APP_ROW), eq(usageDaily.date, today()))).limit(1);
  return {
    orgName: s?.orgName ?? DEFAULTS.orgName, guestEnabled: s?.guestEnabled ?? DEFAULTS.guestEnabled, dailyAnswerLimit: s?.dailyAnswerLimit ?? null, retentionDays: s?.retentionDays ?? null,
    agentCharLimit: s?.agentCharLimit ?? null, agentCharDefault: MAX_AGENT_CHARS, aiPausedReason: s?.aiPausedReason ?? null, todayAnswers: use?.answers ?? 0,
  };
}

defineAction({ name: "settings_get", kind: "read", verb: "analytics.read", input: S.obj(), handler: (ctx) => view(ctx) });

defineAction({
  name: "settings_update", kind: "write", verb: "settings.write",
  input: S.obj({
    orgName: S.str({ maxLength: ORG_NAME_MAX * 4 }),
    guestEnabled: S.bool(),
    dailyAnswerLimit: S.nul(S.int({ maximum: DAILY_LIMIT_MAX })),
    retentionDays: S.nul(S.int({ minimum: 1, maximum: RETENTION_DAYS_MAX })),
    // 비우면 기본값(MAX_AGENT_CHARS). 이미 넘은 에이전트의 자료는 그대로 두고 새 자료만 막는다
    agentCharLimit: S.nul(S.int({ minimum: AGENT_CHAR_LIMIT_MIN, maximum: AGENT_CHAR_LIMIT_MAX })),
  }),
  async handler(ctx, actor, i: Patch) {
    const patch: Patch = {};
    for (const k of FIELDS) if (i[k] !== undefined) (patch as Record<string, unknown>)[k] = i[k];
    if (patch.guestEnabled === null || patch.orgName === null) throw invalid("비울 수 없는 항목입니다.");
    if (patch.orgName !== undefined) {
      patch.orgName = cleanName(patch.orgName);
      if (charLength(patch.orgName) > ORG_NAME_MAX) throw invalid(`이름은 ${ORG_NAME_MAX}자까지입니다.`);
    }
    await ctx.db.transaction(async (tx: any) => {
      const [now] = await tx.select().from(settings).where(eq(settings.id, 1)).limit(1);
      const changed = FIELDS.filter((k) => patch[k] !== undefined && patch[k] !== (now?.[k] ?? DEFAULTS[k]));
      if (!changed.length) return;
      const set = { ...Object.fromEntries(changed.map((k) => [k, patch[k]])), updatedAt: new Date() };
      await tx.insert(settings).values({ id: 1, ...set }).onConflictDoUpdate({ target: settings.id, set });
      // 바뀐 칸의 이름만 남긴다(값은 남기지 않는다)
      await audit(tx, auditActor(actor), "settings.update", { detail: { fields: [...changed] } });
    });
    return view(ctx);
  },
});

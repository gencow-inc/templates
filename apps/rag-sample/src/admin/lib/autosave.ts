/**
 * 초안 자동 저장. 입력이 멈춘 뒤 agent_update_draft를 부른다. 한 번에 하나만 보낸다.
 * 화면을 떠나도 이어져야 해서 구성요소 밖에 둔다. 저장하는 동안 고친 것은 patch에 쌓여 다음 저장에 간다.
 */
import { toast } from "sonner";
import { useDraftStore, hasUnsaved } from "../stores/draftStore";
import { registerReset } from "../stores/reset";
import { deepMerge, readConfig, type AgentConfig } from "../../../gencow/lib/config";
import { errCode, errText } from "./hooks";
import type { AgentInfo } from "./types";

export const AUTOSAVE_DELAY_MS = 800;
type Act = <T = any>(name: string, input?: Record<string, unknown>) => Promise<T>;
let act: Act | null = null;
let timer: number | undefined;
/** 보내는 중인 저장. 끝나면 새 draftRev(실패면 null) */
let inflight: Promise<number | null> | null = null;

export const setSaver = (a: Act) => { act = a; };
registerReset(() => { window.clearTimeout(timer); inflight = null; });

async function saveOnce(): Promise<number | null> {
  const s = useDraftStore.getState(), { agentId, patch, baseRev } = s;
  if (agentId === null || !act) return null;
  s.set({ patch: {}, saving: patch, state: "saving", error: null });
  try {
    const r = await act<{ draftRev: number }>("agent_update_draft", { agentId, baseRev, patch });
    const now = useDraftStore.getState();
    if (now.agentId === agentId) now.set({ saving: null, baseRev: r.draftRev, acked: deepMerge(now.acked, patch), ackedRev: r.draftRev, state: "idle", savedAt: Date.now() });
    return r.draftRev;
  } catch (e) {
    const now = useDraftStore.getState();
    if (now.agentId !== agentId) { toast.error(`앞 에이전트의 설정을 저장하지 못했습니다. ${errText(e)}`); return null; }
    const editedMeanwhile = Object.keys(now.patch).length > 0, code = errCode(e);
    const merged = deepMerge(patch, now.patch) as Record<string, unknown>;
    // 저장하는 동안 이미 더 고쳤다면 그것이 "다음에 고친 것"이다
    const state = code === "STALE_DRAFT" ? "conflict" : code === "VALIDATION_FAILED" ? (editedMeanwhile ? "idle" : "invalid") : "error";
    now.set({ saving: null, patch: merged, state, error: errText(e) });
    if (code === "VALIDATION_FAILED" && editedMeanwhile) schedule();
    return null;
  }
}
function start() {
  if (!inflight) inflight = saveOnce().finally(() => { inflight = null; });
  return inflight;
}
async function step() {
  if (inflight) return; // 끝난 뒤에 남은 것을 다시 예약한다
  const s = useDraftStore.getState();
  if (s.state === "conflict" || s.state === "invalid" || !Object.keys(s.patch).length) return;
  if ((await start()) !== null && Object.keys(useDraftStore.getState().patch).length) schedule();
}
function schedule() {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => void step(), AUTOSAVE_DELAY_MS);
}

export function editDraft(patch: Record<string, unknown>) {
  useDraftStore.getState().edit(patch);
  schedule();
}

/** 남은 것을 지금 모두 저장한다. 저장하지 못한 것이 남으면 false */
export async function flushDraft(): Promise<boolean> {
  window.clearTimeout(timer);
  const agentId = useDraftStore.getState().agentId;
  for (;;) {
    if (inflight) { await inflight; continue; }
    const s = useDraftStore.getState();
    if (s.agentId !== agentId) return true;
    if (s.state === "conflict" || s.state === "invalid") return !hasUnsaved(s);
    if (!Object.keys(s.patch).length) return true;
    if ((await start()) === null) return false;
  }
}

async function saveDetached(agentId: number, patch: Record<string, unknown>, baseRev: number, running: Promise<number | null> | null) {
  const rev = running ? await running : baseRev;
  if (!Object.keys(patch).length) return;
  try {
    if (rev === null || !act) throw new Error("앞의 저장이 실패했습니다.");
    await act("agent_update_draft", { agentId, baseRev: rev, patch });
  } catch (e) { toast.error(`앞 에이전트의 설정을 저장하지 못했습니다. ${errText(e)}`); }
}
/** 초안을 연다. 다른 에이전트의 저장하지 않은 것이 남아 있으면 따로 저장한다 */
export function openDraft(agentId: number, rev: number) {
  const s = useDraftStore.getState();
  if (s.agentId !== null && s.agentId !== agentId && hasUnsaved(s)) { window.clearTimeout(timer); void saveDetached(s.agentId, s.patch, s.baseRev, inflight); }
  s.open(agentId, rev);
}

/** "다른 사람이 바꿨습니다" 뒤의 두 길. 지금 서버의 rev를 받아 부른다 */
export function takeServerDraft(rev: number) {
  window.clearTimeout(timer);
  useDraftStore.getState().set({ patch: {}, saving: null, acked: {}, ackedRev: 0, baseRev: rev, state: "idle", error: null });
}
export function overwriteDraft(rev: number) {
  useDraftStore.getState().set({ baseRev: rev, state: "idle", error: null });
  return flushDraft();
}

/** 화면에 보이는 설정 = 서버의 초안 + 아직 다시 읽지 못한 저장분 + 보내는 중 + 저장 전 */
export function useShownDraft(agent: AgentInfo): AgentConfig {
  const mine = useDraftStore((s) => s.agentId === agent.id);
  const acked = useDraftStore((s) => s.acked), ackedRev = useDraftStore((s) => s.ackedRev);
  const saving = useDraftStore((s) => s.saving), patch = useDraftStore((s) => s.patch);
  if (!mine) return agent.draftConfig;
  let c: unknown = agent.draftConfig;
  if (agent.draftRev < ackedRev) c = deepMerge(c, acked);
  if (saving) c = deepMerge(c, saving);
  return readConfig(deepMerge(c, patch));
}

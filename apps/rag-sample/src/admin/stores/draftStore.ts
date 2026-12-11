/**
 * 아직 저장하지 않은 설정 변경분(patch)과 저장 상태. 서버의 설정 전체를 복사하지 않는다.
 * 화면 값은 "서버 값 + acked + saving + patch"다. acked는 저장은 됐지만 다시 읽은 값에는 아직 없는 변경분이다.
 * 저장하는 일은 lib/autosave.ts가 한다.
 */
import { create } from "zustand";
import { registerReset } from "./reset";
import { deepMerge } from "../../../gencow/lib/config";

/** `invalid`는 서버가 값을 거절한 상태다. 다음에 고칠 때까지 자동 저장을 멈춘다 */
export type SaveState = "idle" | "saving" | "error" | "invalid" | "conflict";
type Data = {
  agentId: number | null; patch: Record<string, unknown>; baseRev: number; saving: Record<string, unknown> | null; state: SaveState; error: string | null;
  acked: Record<string, unknown>; ackedRev: number; savedAt: number | null;
};
type DraftState = Data & {
  open(agentId: number, rev: number): void;
  edit(patch: Record<string, unknown>): void;
  set(next: Partial<Data>): void;
};
const empty: Data = { agentId: null, patch: {}, baseRev: 0, saving: null, state: "idle", error: null, acked: {}, ackedRev: 0, savedAt: null };
export const useDraftStore = create<DraftState>()((set) => ({
  ...empty,
  open: (agentId, rev) => set((s) => (s.agentId === agentId
    ? { baseRev: Object.keys(s.patch).length || s.saving ? s.baseRev : Math.max(rev, s.baseRev), ...(rev >= s.ackedRev && Object.keys(s.acked).length ? { acked: {} } : {}) }
    : { ...empty, agentId, baseRev: rev })),
  edit: (patch) => set((s) => ({ patch: deepMerge(s.patch, patch), state: s.state === "conflict" ? "conflict" : "idle", error: s.state === "conflict" ? s.error : null })),
  set: (next) => set(next),
}));
export const hasUnsaved = (s: Pick<DraftState, "patch" | "saving">) => !!s.saving || Object.keys(s.patch).length > 0;
registerReset(() => useDraftStore.setState(empty));

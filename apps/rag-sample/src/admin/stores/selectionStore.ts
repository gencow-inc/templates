/** 자료·대화 목록의 여러 개 선택. 쪽이나 거르기가 바뀌면 비운다 */
import { create } from "zustand";
import { registerReset } from "./reset";

type SelectionState = { scope: string; ids: number[]; use(scope: string): void; toggle(id: number, max?: number): void; setAll(ids: number[]): void; clear(): void };
export const useSelectionStore = create<SelectionState>()((set) => ({
  scope: "", ids: [],
  use: (scope) => set((s) => (s.scope === scope ? s : { scope, ids: [] })),
  toggle: (id, max = 50) => set((s) => ({ ids: s.ids.includes(id) ? s.ids.filter((x) => x !== id) : s.ids.length < max ? [...s.ids, id] : s.ids })),
  setAll: (ids) => set({ ids: ids.slice(0, 50) }),
  clear: () => set({ ids: [] }),
}));
registerReset(() => useSelectionStore.setState({ scope: "", ids: [] }));

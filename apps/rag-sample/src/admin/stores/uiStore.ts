/** 메뉴와 묶음의 접힘. 지워져도 되는 값이라 브라우저에 저장한다 */
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { registerReset } from "./reset";

type UiState = { collapsed: Record<string, boolean>; toggle: (key: string) => void };
export const useUiStore = create<UiState>()(persist((set) => ({ collapsed: {}, toggle: (key) => set((s) => ({ collapsed: { ...s.collapsed, [key]: !s.collapsed[key] } })) }), { name: "rag-ui" }));
registerReset(() => useUiStore.setState({ collapsed: {} }));

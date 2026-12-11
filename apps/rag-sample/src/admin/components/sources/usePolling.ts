import { useEffect } from "react";

/** 읽은 값이 "아직 읽는 중"인 동안만 다시 읽도록 상태를 맞춘다(로컬 런타임은 실시간 알림이 되지 않는다) */
export function usePolling(busy: boolean | undefined, set: (v: boolean) => void) {
  useEffect(() => { if (busy !== undefined) set(busy); }, [busy, set]);
}

/**
 * gencow/lib/answer/nobasis.ts — 근거 없음 표시. 모델은 근거로 답할 수 없으면 답 전체를 이 표시로 시작한다.
 * 스트리밍과 한 번에 받기가 같은 함수를 지난다.
 *  - 받은 글(앞의 공백·줄바꿈 제외)이 표시의 앞부분과 같은 동안은 내보내지 않고 모은다. 표시가 완성되면 근거 없음이다.
 *  - 답 중간의 표시는 지운다. 끝부분이 표시의 앞부분이면 다음 조각을 볼 때까지 붙잡아, 표시의 일부도 나가지 않는다.
 */
export const NO_BASIS_MARK = "[[NO_BASIS]]";
/** 답이 여기까지에서 끝났으면 잘린 표시로 본다(`[` 하나는 보통 글이다) */
const OPENING = NO_BASIS_MARK.slice(0, 2);
/** 지운 자리의 앞뒤가 이어져 다시 표시가 되는 것까지 지운다 */
const strip = (s: string) => { for (let i = s.indexOf(NO_BASIS_MARK); i >= 0; i = s.indexOf(NO_BASIS_MARK)) s = s.slice(0, i) + s.slice(i + NO_BASIS_MARK.length); return s; };

export function noBasisFilter(emit?: (text: string) => void) {
  let state: "holding" | "passing" | "no_basis" = "holding", pending = "", text = "", emitted = false;
  const send = (s: string) => { if (!s) return; text += s; if (emit) { emitted = true; emit(s); } };
  const pass = () => {
    pending = strip(pending);
    let keep = Math.min(NO_BASIS_MARK.length - 1, pending.length);
    while (keep > 0 && !NO_BASIS_MARK.startsWith(pending.slice(pending.length - keep))) keep--;
    const out = pending.slice(0, pending.length - keep);
    pending = pending.slice(pending.length - keep);
    send(out);
  };
  return {
    /** 내보낸 조각이 있으면 true(그 뒤에는 다시 부르지 않는다) */
    get emitted() { return emitted; },
    /** 조각을 넣는다. 근거 없음이 정해지면 true를 돌려준다(부르는 쪽이 모델 호출을 멈춘다) */
    push(chunk: string): boolean {
      if (state === "no_basis") return true;
      pending += chunk;
      if (state === "holding") {
        const head = pending.trimStart();
        if (head.startsWith(NO_BASIS_MARK)) { state = "no_basis"; pending = ""; return true; }
        if (NO_BASIS_MARK.startsWith(head)) return false;
        state = "passing";
      }
      pass();
      return false;
    },
    /** 답이 끝났다. 붙잡은 글을 마저 내보낸다 */
    end(): { noBasis: boolean; text: string } {
      if (state === "holding") {
        const head = pending.trim();
        if (head.startsWith(OPENING) && NO_BASIS_MARK.startsWith(head)) state = "no_basis";
        else if (head) send(pending);
      } else if (state === "passing" && !pending.startsWith(OPENING)) send(pending);
      pending = "";
      // 저장하는 글은 나간 조각을 이은 글에서도 한 번 더 지운다
      return state === "no_basis" ? { noBasis: true, text: "" } : { noBasis: false, text: strip(text) };
    },
  };
}

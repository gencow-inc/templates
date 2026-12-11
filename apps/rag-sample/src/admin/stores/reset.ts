/** 로그아웃하면 admin 저장소를 모두 비운다. 저장소는 만들 때 비우는 함수를 여기에 등록한다 */
const resets = new Set<() => void>();
export const registerReset = (fn: () => void) => { resets.add(fn); };
export const resetStores = () => resets.forEach((f) => f());

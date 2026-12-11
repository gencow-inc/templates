/** 플레이그라운드 탭이 함께 받는 것: 화면에 보이는 설정과 칸별 오류 */
import type { AgentConfig } from "../../../../gencow/lib/config";
import type { AgentInfo } from "../../lib/types";

export type TabProps = { agent: AgentInfo; cfg: AgentConfig; problem: (path: string) => string | undefined };

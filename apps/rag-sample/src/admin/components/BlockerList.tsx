/** 게시할 수 없는 까닭 */
import { A, LINK } from "./ui";
import { BLOCKERS } from "../lib/labels";
import { PATHS, agentPath } from "../routes";

export function BlockerList({ blockers, agentId, onNavigate }: { blockers: string[]; agentId: number; onNavigate?: () => void }) {
  return (
    <ul className="mt-1 list-disc pl-5">
      {blockers.map((b) => {
        const info = BLOCKERS[b] ?? { text: b };
        return (
          <li key={b} className="break-words">
            {info.text}
            {info.tab && <> <A to={info.tab === "settings" ? PATHS.settings : agentPath(agentId, info.tab)} className={LINK} onClick={() => onNavigate?.()}>{info.link}</A></>}
          </li>
        );
      })}
    </ul>
  );
}

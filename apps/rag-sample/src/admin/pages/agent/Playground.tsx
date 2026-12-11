/** 플레이그라운드: 왼쪽 개요(모델, 자료, 지시문), 오른쪽 미리보기. 고치면 초안에 자동 저장한다 */
import { useEffect, useMemo } from "react";
import { validateConfig } from "../../../../gencow/lib/config";
import { useAct } from "../../lib/hooks";
import { flushDraft, openDraft, setSaver, useShownDraft } from "../../lib/autosave";
import { hasUnsaved, useDraftStore } from "../../stores/draftStore";
import { TopBar } from "../../components/playground/TopBar";
import { OverviewTab } from "../../components/playground/OverviewTab";
import { PreviewPane } from "../../components/playground/PreviewPane";
import type { AgentInfo } from "../../lib/types";

export function Playground({ agent }: { agent: AgentInfo }) {
  const act = useAct();
  useEffect(() => { setSaver(act); }, [act]);
  useEffect(() => { openDraft(agent.id, agent.draftRev); }, [agent.id, agent.draftRev]);
  // 화면을 떠날 때 남은 것을 저장한다. 창을 닫으려 하면 알린다
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (hasUnsaved(useDraftStore.getState())) { void flushDraft(); e.preventDefault(); } };
    window.addEventListener("beforeunload", warn);
    return () => { window.removeEventListener("beforeunload", warn); void flushDraft(); };
  }, []);

  const cfg = useShownDraft(agent);
  const errors = useMemo(() => validateConfig(cfg), [cfg]);
  const problem = (path: string) => errors.find((e) => e.path === path)?.message;
  const props = { agent, cfg, problem };

  return (
    <div>
      <TopBar agent={agent} />
      <div className="grid grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)] lg:items-start">
        <div className="min-w-0 border-b p-3 md:p-4 lg:border-r lg:border-b-0">
          <a href="#preview" className="mb-2 inline-block rounded-xs text-xs font-medium text-primary underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 lg:hidden">미리보기로 내려가기</a>
          <OverviewTab {...props} />
        </div>
        <section id="preview" aria-label="미리보기" className="min-w-0 lg:sticky lg:top-0 lg:max-h-dvh lg:overflow-y-auto">
          <PreviewPane key={agent.id} agent={agent} />
        </section>
      </div>
    </div>
  );
}

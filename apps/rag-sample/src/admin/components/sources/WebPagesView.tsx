/**
 * 웹 자료의 쪽 화면: 읽는 진행, 읽음·못 읽음·뺌 탭, 경로 트리에서 고르기, 다시 읽기와 확인, 범위를 고쳐 다시 찾기.
 * 고른 것은 "적용"을 누르기 전에는 이 화면에만 있다. 서버에는 바꾼 것만 보낸다(말하지 않은 쪽은 그대로).
 */
import { useId, useState } from "react";
import { RefreshCw, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { WEB_MAX_PAGES } from "../../../../gencow/constants";
import { ErrorNote, Loading, Note, SMALL, toast, useBusy } from "../ui";
import { SelectBox } from "../forms";
import { ActionFailure, errText, useAct, useRead, type ActError } from "../../lib/hooks";
import { fmtNum, fmtTime } from "../../lib/format";
import type { SourceDetail, SourceStatus } from "../../lib/types";
import { SourceStatusBadge } from "./status";
import { WebOptionsForm } from "./WebOptionsForm";
import { WebPageTree, checkState, type TreeProps } from "./WebPageTree";
import { useWebPages } from "./useWebPages";
import { MODE_LABEL, buildTree, matches, readableTitle, type WebPageItem, type WebPages, type WebSort, type WebTab } from "./web";

const TAB_LABEL: Record<WebTab, string> = { ok: "읽음", failed: "못 읽음", excluded: "뺌" };
const EMPTY_TEXT: Record<WebTab, string> = { ok: "읽은 쪽이 없습니다.", failed: "못 읽은 쪽이 없습니다.", excluded: "뺀 쪽이 없습니다." };
const ROOT = "flex min-w-0 flex-col gap-3";
const SORTS = [{ value: "url", label: "주소 순" }, { value: "chars", label: "글자가 많은 순" }];

type Props = { agentId: number; sourceId: number; onApplied?: () => void };
export function WebPagesView(props: Props) {
  return <PagesOf key={`${props.agentId}:${props.sourceId}`} {...props} />;
}

function PagesOf({ agentId, sourceId, onApplied }: Props) {
  const { loaders, head, rows, error, busy, complete, listed, progressText } = useWebPages(agentId, sourceId);
  const act = useAct();
  const [acting, wrap] = useBusy();
  const [tab, setTab] = useState<WebTab>("ok");
  const [search, setSearch] = useState(""), [sort, setSort] = useState<WebSort>("url");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  /** 아직 적용하지 않은 선택. documentId → 고름 */
  const [changes, setChanges] = useState<ReadonlyMap<number, boolean>>(new Map());
  const [scopeOpen, setScopeOpen] = useState(false);
  const [applying, setApplying] = useState(false), [applyError, setApplyError] = useState<ActError | string | null>(null);
  const [openText, setOpenText] = useState<number | null>(null);
  // "글 보기"를 처음 누른 뒤에만 읽은 글을 가져온다
  const [wantText, setWantText] = useState(false);
  const texts = useRead<SourceDetail>("source_get", { agentId, sourceId }, { skip: !wantText });
  const scopeId = useId();

  // `loaders`는 두 갈래에서 같은 자리에 있어야 한다. 자리가 바뀌면 다시 만들어져 읽은 것을 버리기를 되풀이한다
  if (!head) return <div className={ROOT}>{loaders}<ErrorNote error={error} />{!error && <Loading />}</div>;

  const { progress, confirm, config, limits } = head;
  const review = progress.status === "review";
  const shownTab: WebTab = tab === "failed" && !head.tabs.failed ? "ok" : tab;
  const tabs = (["ok", "failed", "excluded"] as const).filter((t) => t !== "failed" || head.tabs.failed > 0);

  const all = [...rows.ok, ...rows.failed, ...rows.excluded];
  const isSelected = (i: WebPageItem) => (i.selectable ? changes.get(i.documentId) ?? i.selected : i.selected);
  const picked = all.filter(isSelected);
  const pickedChars = picked.reduce((n, i) => n + i.charCount, 0);
  const include = all.filter((i) => i.selectable && !i.selected && changes.get(i.documentId) === true).map((i) => i.documentId);
  const exclude = all.filter((i) => i.selectable && i.selected && changes.get(i.documentId) === false).map((i) => i.documentId);
  const changed = include.length + exclude.length;
  const locked = busy || !!confirm || applying;
  const over = pickedChars > limits.chars;
  const canApply = complete && !locked && !over && (changed > 0 || (review && picked.length > 0));

  const select = (items: WebPageItem[], value: boolean) => {
    setApplyError(null);
    setChanges((prev) => {
      const next = new Map(prev);
      for (const i of items) if (i.selectable) { if (i.selected === value) next.delete(i.documentId); else next.set(i.documentId, value); }
      return next;
    });
  };
  const reset = () => { setChanges(new Map()); setApplyError(null); };

  const apply = async () => {
    if (!canApply) return;
    setApplying(true); setApplyError(null);
    try {
      await act("web_select", { agentId, sourceId, include, exclude });
      setChanges(new Map());
      toast(review ? "고른 쪽을 읽기 시작합니다." : "적용했습니다. 뺀 쪽은 바로 검색에서 빠집니다.");
      onApplied?.();
    } catch (e) {
      const total = e instanceof ActionFailure && e.err.code === "QUOTA_EXCEEDED" ? e.err.details?.charTotal : undefined;
      setApplyError(total === undefined ? errText(e) : `${errText(e)} 이대로 적용하면 ${fmtNum(total)}자가 되어 한도 ${fmtNum(limits.chars)}자를 넘습니다. 고른 쪽을 줄여 주세요.`);
    } finally { setApplying(false); }
  };
  // 실패한 자료의 "다시 시도"는 실패한 것과 같은 일을 다시 한다
  const resync = async () => {
    const failed = progress.status === "failed";
    if (await wrap(() => act(failed ? "source_retry" : "web_resync", { agentId, sourceId }), "다시 읽습니다.")) reset();
  };
  const cancel = async () => {
    if (await wrap(() => act("web_cancel", { agentId, sourceId }), "읽기를 취소했습니다.")) reset();
  };
  const decide = async (accept: boolean) => {
    const done = accept ? "다시 읽은 결과를 적용했습니다." : "적용하지 않았습니다. 전에 읽은 내용을 그대로 씁니다.";
    if (await wrap(() => act("web_resync_confirm", { agentId, sourceId, apply: accept }), done)) reset();
  };

  const items = rows[shownTab].filter((i) => matches(i, search));
  const top = checkState(items, isSelected);
  const treeProps: TreeProps = {
    isSelected, onSelect: select, locked,
    // 찾는 동안에는 맞는 쪽이 접힌 폴더에 숨지 않게 모두 편다
    isCollapsed: (path) => !search.trim() && collapsed.has(`${shownTab}:${path}`),
    onToggle: (path) => setCollapsed((prev) => { const next = new Set(prev), k = `${shownTab}:${path}`; if (!next.delete(k)) next.add(k); return next; }),
    openText, onOpenText: (v) => { setOpenText(v); if (v !== null) setWantText(true); },
    textOf: (id) => (texts.data ? texts.data.documents.find((d) => d.id === id)?.content ?? "" : undefined), textError: texts.error?.message,
  };
  const tree = buildTree(items, sort);

  return (
    <div className={ROOT}>
      {loaders}
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <SourceStatusBadge status={progress.status as SourceStatus} />
          <span className={SMALL}>{MODE_LABEL[config.mode]} · 마지막으로 읽은 때 {fmtTime(head.lastSyncedAt)}</span>
        </div>
        <p className={`${SMALL} break-all`}>{readableTitle(config.url)}</p>
        <div className="mt-1 flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" disabled={busy || acting || applying} onClick={() => void resync()}><RefreshCw aria-hidden="true" />{progress.status === "failed" ? "다시 시도" : "다시 읽기"}</Button>
          <Button type="button" variant="outline" size="sm" aria-expanded={scopeOpen} aria-controls={scopeOpen ? scopeId : undefined} onClick={() => setScopeOpen((v) => !v)}><SlidersHorizontal aria-hidden="true" />{scopeOpen ? "읽을 범위 닫기" : "읽을 범위 고치기"}</Button>
        </div>
      </div>

      {scopeOpen && (
        <section id={scopeId} aria-label="읽을 범위" className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-3">
          <p className={SMALL}>고친 범위로 쪽을 다시 찾습니다. 앞의 선택은 같은 주소의 쪽에 이어지고, 범위 밖이 된 쪽은 빠집니다. 찾은 뒤 다시 골라 적용합니다.</p>
          <WebOptionsForm agentId={agentId} sourceId={sourceId} initial={config} disabled={busy || applying} disabledReason="읽기가 끝난 뒤에 다시 찾을 수 있습니다."
            onStarted={() => { setScopeOpen(false); reset(); toast("쪽을 다시 찾습니다."); }} />
        </section>
      )}

      {busy && <ReadingNote progress={progress} canceling={acting} onCancel={() => void cancel()} />}
      {progress.errorText && !busy && <ErrorNote error={progress.errorText} />}
      {progress.capped && <Note tone="warning">쪽 상한({WEB_MAX_PAGES}쪽)에서 멈췄습니다. 더 있는 쪽은 읽지 않았습니다. 넣을 경로나 뺄 경로로 범위를 좁혀 다시 찾을 수 있습니다.</Note>}
      {confirm && !busy && (
        <Note tone="warning" role="alert">
          <p className="font-semibold">{confirm.message}</p>
          <p className="mt-1">적용하기 전에는 전에 읽은 내용으로 답합니다. 정하기 전에는 쪽을 고를 수 없습니다.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={acting} onClick={() => void decide(true)}>다시 읽은 결과 적용</Button>
            <Button type="button" size="sm" variant="outline" disabled={acting} onClick={() => void decide(false)}>적용하지 않기</Button>
          </div>
        </Note>
      )}
      {review && !busy && !confirm && <Note>찾은 쪽을 확인해 고른 뒤 아래의 읽기 단추를 누르세요. 누르기 전에는 새로 찾은 내용이 답에 쓰이지 않습니다.</Note>}
      <ErrorNote error={error} />

      <Tabs value={shownTab} onValueChange={(v) => { setTab(v as WebTab); setOpenText(null); }} className="min-w-0">
        <TabsList aria-label="쪽의 상태" className="max-w-full">
          {tabs.map((t) => <TabsTrigger key={t} value={t}>{TAB_LABEL[t]} <span className="tabular-nums">{fmtNum(head.tabs[t])}</span></TabsTrigger>)}
        </TabsList>
        <TabsContent value={shownTab} className="flex min-w-0 flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            <Input type="search" aria-label="주소 검색" placeholder="주소 검색" className="min-w-40 flex-1" value={search} onChange={(e) => setSearch(e.target.value)} />
            <SelectBox label="쪽 정렬" value={sort} options={SORTS} onChange={(v) => setSort(v as WebSort)} className="w-36" />
          </div>
          {!listed ? <Loading>쪽 목록을 불러오는 중… {progressText}</Loading>
            : !items.length ? <p className={`${SMALL} py-4 text-center`}>{search.trim() ? "맞는 주소가 없습니다." : busy && !rows[shownTab].length ? "읽기가 끝나면 쪽이 보입니다." : EMPTY_TEXT[shownTab]}</p>
              : (
                <div className="min-w-0 rounded-lg border bg-card px-2 py-1">
                  {shownTab !== "failed" && (
                    <Label className="flex items-center gap-2 border-b py-2 text-xs">
                      <Checkbox checked={top.checked} indeterminate={top.indeterminate} disabled={locked || !top.pickable.length} onCheckedChange={(v) => select(top.pickable, !!v)} />
                      {search.trim() ? "검색한 쪽 모두 고르기" : "이 탭의 쪽 모두 고르기"}
                    </Label>
                  )}
                  <WebPageTree label={`${TAB_LABEL[shownTab]} 쪽 목록`} nodes={tree} {...treeProps} />
                </div>
              )}
          {shownTab === "excluded" && <p className={SMALL}>뺀 쪽은 읽은 글을 남기지 않습니다. 다시 넣으면 새로 읽어야 할 수 있습니다. 경로 규칙으로 뺀 쪽은 "읽을 범위 고치기"에서 규칙을 바꾸세요.</p>}
        </TabsContent>
      </Tabs>

      <div className="sticky -bottom-4 flex flex-col gap-2 border-t bg-popover py-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div className="min-w-0">
            <p role="status" className="text-sm font-semibold tabular-nums">{listed ? `고른 ${fmtNum(picked.length)}쪽, 글자 ${fmtNum(pickedChars)}` : "고른 쪽을 세는 중…"}</p>
            <p className={`${SMALL} tabular-nums`}>에이전트의 남은 글자 {fmtNum(Math.max(0, limits.chars - limits.used))}자 (지금 {fmtNum(limits.used)} / {fmtNum(limits.chars)}자)</p>
            {changed > 0 && <p className={SMALL}>적용 전 변경: 넣기 {fmtNum(include.length)}쪽, 빼기 {fmtNum(exclude.length)}쪽</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={!changed || applying} onClick={reset}>취소</Button>
            <Button type="button" disabled={!canApply} onClick={() => void apply()}>{review ? `고른 ${fmtNum(picked.length)}쪽 읽기` : "적용"}</Button>
          </div>
        </div>
        {over && <p role="alert" className="text-xs text-danger">고른 글자가 에이전트 한도 {fmtNum(limits.chars)}자를 넘습니다. 쪽을 줄여 주세요.</p>}
        <ErrorNote error={applyError} />
      </div>
    </div>
  );
}

function ReadingNote({ progress, onCancel, canceling }: { progress: WebPages["progress"]; onCancel: () => void; canceling: boolean }) {
  return (
    <div className="rounded-lg border bg-card p-3">
      <Loading>{progress.discovering ? `쪽을 읽는 중… ${fmtNum(progress.read)}쪽 읽음 (찾은 주소 ${fmtNum(progress.found)}개)` : "고른 쪽을 색인하는 중…"}</Loading>
      <p className={`${SMALL} mt-1`}>{progress.discovering ? "쪽을 차례로 읽어 오래 걸릴 수 있습니다. 이 창을 닫아도 계속 읽습니다." : "이 창을 닫아도 계속합니다."} 읽는 동안에는 쪽을 고를 수 없습니다.</p>
      {progress.discovering && <Button type="button" variant="outline" size="sm" className="mt-2" disabled={canceling} onClick={onCancel}>{canceling ? "취소하는 중…" : "읽기 취소"}</Button>}
    </div>
  );
}

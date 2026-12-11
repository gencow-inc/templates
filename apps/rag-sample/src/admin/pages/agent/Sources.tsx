/** 자료: 공개 경고, 추가 단추, 종류별 수와 저장 한도, 표(검색·거르기·정렬·쪽은 주소에), 여러 개 지우기·내보내기 */
import { useEffect, useState, type FormEvent } from "react";
import { Download, Globe, MoreHorizontal, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import { strToU8, zipSync } from "fflate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { BULK_MAX, POLL_INGEST_MS } from "../../../../gencow/constants";
import { CELL, EmptyState, ErrorNote, FormDialog, Lb, LINK, Loading, Meter, Note, PageHeader, PAGE, SMALL, Stat, T_BODY, T_HEAD, T_ROW, toast, useBusy } from "../../components/ui";
import { Pager, SelectBox } from "../../components/forms";
import { APPLY_NOW_NOTE, LearningBadge, PUBLIC_WARNING, STATUS_LABEL, SourceStatusBadge, TYPE_LABEL, isBusySource, summaryOf, missingNotes } from "../../components/sources/status";
import { AddSourceDialog, EditSourceDialog, RenameSourceDialog, SheetLikeDialog, ViewSourceDialog } from "../../components/sources/SourceDialogs";
import { WebSourceDialog } from "../../components/sources/WebSourceDialog";
import { WebPagesView } from "../../components/sources/WebPagesView";
import { readableTitle, type WebDetail } from "../../components/sources/web";
import { usePolling } from "../../components/sources/usePolling";
import { ActionFailure, errText, query, setQuery, useAct, useCall, useRead } from "../../lib/hooks";
import { useRetrySource } from "../../lib/upload";
import { download, fmtNum, fmtTime } from "../../lib/format";
import { useSelectionStore } from "../../stores/selectionStore";
import type { AgentInfo, SourceExport, SourceItem, SourceList } from "../../lib/types";
import type { Me } from "../../lib/me";

const TYPE_FILTER = [{ value: "all", label: "모든 종류" }, ...Object.entries(TYPE_LABEL).map(([value, label]) => ({ value, label }))];
const STATUS_FILTER = [{ value: "all", label: "모든 상태" }, ...(["processing", "ready", "partial", "failed", "review"] as const).map((v) => ({ value: v, label: STATUS_LABEL[v].label }))];
/** 웹 자료의 이름은 주소로 만든 것일 수 있어, 인코딩된 한글을 풀어서 보인다 */
const shown = (s: { type: string; title: string }) => (s.type === "web" ? readableTitle(s.title) : s.title);
const SORTS = [{ value: "updated", label: "최근 고친 순" }, { value: "title", label: "제목 순" }, { value: "size", label: "글자가 많은 순" }];
const DELETE_NOTE = "바로 검색에서 빠지고 되돌릴 수 없습니다. 지난 대화의 근거는 제목만 남습니다.";

type Open = { kind: "add"; type: "file" | "text" | "qa" } | { kind: "web-add" } | { kind: "view" | "edit" | "web"; id: number; title: string } | { kind: "rename"; source: SourceItem } | { kind: "delete"; ids: number[]; name: string } | null;

/** zip 안의 이름: 경로 글자를 지우고, 같은 이름에는 번호를 붙인다 */
function zipName(raw: string, used: Set<string>): string {
  const clean = raw.replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/^\.+/, "").trim() || "source";
  const dot = clean.lastIndexOf("."), base = dot > 0 ? clean.slice(0, dot) : clean, ext = dot > 0 ? clean.slice(dot) : "";
  let name = clean;
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} (${n})${ext}`;
  used.add(name.toLowerCase());
  return name;
}

export function Sources({ me, agent, loc }: { me: Me; agent: AgentInfo; loc: string }) {
  const q = query(loc), agentId = agent.id;
  const filters = { q: q.get("q") ?? "", type: q.get("type") ?? "", status: q.get("status") ?? "", sort: q.get("sort") ?? "updated", page: Math.max(1, Number(q.get("page")) || 1) };
  const input = { agentId, sort: filters.sort, page: filters.page, ...(filters.q ? { q: filters.q } : {}), ...(filters.type ? { type: filters.type } : {}), ...(filters.status ? { status: filters.status } : {}) };
  const [busy, setBusy] = useState(false);
  const { data, error, loading } = useRead<SourceList>("source_list", input, { pollMs: busy ? POLL_INGEST_MS : null });
  usePolling(data?.busy, setBusy);
  const [open, setOpen] = useState<Open>(null);
  const filtered = !!(filters.q || filters.type || filters.status);

  const selection = useSelectionStore();
  const scope = `sources:${agentId}:${JSON.stringify(filters)}`;
  useEffect(() => { useSelectionStore.getState().use(scope); }, [scope]);
  const pageIds = data?.items.map((s) => s.id) ?? [];
  const selected = selection.scope === scope ? selection.ids.filter((id) => pageIds.includes(id)) : [];

  // 마지막 쪽의 것을 모두 지웠으면 앞 쪽으로
  useEffect(() => { if (data && data.page > 1 && !data.items.length && !loading) setQuery({ page: Math.max(1, Math.ceil(data.total / data.pageSize)) }); }, [data, loading]);

  const call = useCall();
  const [exporting, setExporting] = useState<string | null>(null);
  const exportOne = async (id: number) => {
    try { const f = await call<SourceExport>("source_export", { agentId, sourceId: id }); download(f.filename, f.content, f.mime); }
    catch (e) { toast.error(errText(e)); }
  };
  const exportMany = async (ids: number[]) => {
    const files: Record<string, Uint8Array> = {}, used = new Set<string>(), failed: string[] = [];
    // 서버는 한 번에 하나만 만든다. 차례로 부른다
    for (const [i, id] of ids.entries()) {
      setExporting(`내보내는 중 ${i + 1} / ${ids.length}`);
      try { const f = await call<SourceExport>("source_export", { agentId, sourceId: id }); files[zipName(f.filename, used)] = strToU8(f.content); }
      catch (e) { failed.push(`${data?.items.find((s) => s.id === id)?.title ?? id}: ${errText(e)}`); }
    }
    setExporting(null);
    if (Object.keys(files).length) download(`${zipName(agent.name, new Set())}-sources.zip`, zipSync(files) as BlobPart, "application/zip");
    if (failed.length) toast.error(`${failed.length}개는 내보내지 못했습니다. ${failed[0]}`);
  };

  // 실패한 자료를 모두(거르기와 쪽에 상관없이) 차례로 다시 읽는다. 연달아 부르면 플랫폼의 작업 등록 한도(429)에 걸리므로 간격을 두고, 답이 없으면 물러나며 다시 보낸다
  const retry = useRetrySource();
  const [retrying, setRetrying] = useState<string | null>(null);
  const failedAll = useRead<SourceList>("source_list", { agentId, sort: "updated", page: 1, status: "failed" }, { pollMs: busy ? POLL_INGEST_MS : null }).data;
  const retryAllFailed = async () => {
    const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    setRetrying("실패한 자료를 찾는 중");
    const todo: SourceItem[] = [];
    try {
      // 다시 읽으면 목록에서 빠져 쪽이 밀리므로, 먼저 모두 모은다
      for (let page = 1; ; page++) {
        const r = await call<SourceList>("source_list", { agentId, sort: "updated", page, status: "failed" });
        todo.push(...r.items.filter((s) => s.type !== "web"));
        if (page * r.pageSize >= r.total) break;
      }
    } catch (e) { setRetrying(null); toast.error(errText(e)); return; }
    const errors: string[] = [];
    let ok = 0;
    for (const [i, s] of todo.entries()) {
      setRetrying(`다시 읽는 중 ${i + 1} / ${todo.length}`);
      for (let attempt = 0; ; attempt++) {
        try { await retry(agentId, s.id); ok++; break; }
        catch (e) {
          if (e instanceof ActionFailure || attempt >= 3) { errors.push(errText(e)); break; }
          await sleep([3000, 6000, 12000][attempt]);
        }
      }
      if (i < todo.length - 1) await sleep(1000);
    }
    setRetrying(null);
    if (ok) toast(`${ok}개를 다시 읽습니다.`);
    if (errors.length) toast.error(`${errors.length}개는 다시 읽지 못했습니다. ${errors[0]}`);
  };

  const counts = data?.counts;
  return (
    <div className={PAGE}>
      <PageHeader title="자료" sub={data && <span className="flex flex-wrap items-center gap-2"><LearningBadge learning={data.learning} />답의 근거가 되는 것입니다.</span>}
        actions={<>
          {!!failedAll?.total && <Button variant="outline" disabled={!!retrying} onClick={() => void retryAllFailed()}><RefreshCw aria-hidden="true" />{retrying ?? `실패한 ${failedAll.total}개 다시 읽기`}</Button>}
          {me.features.web && <Button variant="outline" onClick={() => setOpen({ kind: "web-add" })}><Globe aria-hidden="true" />웹사이트</Button>}
          <Button variant="outline" onClick={() => setOpen({ kind: "add", type: "file" })}><Plus aria-hidden="true" />파일</Button>
          <Button variant="outline" onClick={() => setOpen({ kind: "add", type: "text" })}><Plus aria-hidden="true" />글</Button>
          <Button onClick={() => setOpen({ kind: "add", type: "qa" })}><Plus aria-hidden="true" />Q&A</Button>
        </>} />
      <Note tone="warning" className="mb-4">{PUBLIC_WARNING} {APPLY_NOW_NOTE}</Note>
      <ErrorNote error={error} className="mb-3" />
      {data && counts && (
        <>
          <div className="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {(["web", "file", "text", "qa"] as const).filter((t) => t !== "web" || me.features.web || counts.web > 0).map((t) => <Stat key={t} label={TYPE_LABEL[t]} value={`${fmtNum(counts[t])}개`} />)}
          </div>
          <div className="mb-4 grid gap-3 rounded-xl border bg-card p-4 sm:grid-cols-2">
            <Meter label="읽은 글자" used={data.charTotal} limit={data.limits.chars} unit="자" />
            <Meter label="자료 수" used={data.sourceCount} limit={data.limits.sources} unit="개" />
          </div>
        </>
      )}
      <Filters key={filters.q} filters={filters} />
      {selected.length > 0 && (
        <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border bg-accent px-3 py-2" role="region" aria-label="고른 자료">
          <span className="text-sm font-medium">{selected.length}개 고름</span>
          <Button variant="outline" size="sm" disabled={!!exporting} onClick={() => void exportMany(selected)}><Download aria-hidden="true" />내보내기 (zip)</Button>
          <Button variant={"danger" as any} size="sm" onClick={() => setOpen({ kind: "delete", ids: selected, name: `고른 자료 ${selected.length}개` })}><Trash2 aria-hidden="true" />지우기</Button>
          <Button variant="ghost" size="sm" onClick={selection.clear}>선택 풀기</Button>
          {exporting && <span role="status" className={SMALL}>{exporting}</span>}
        </div>
      )}
      {loading && !data && <Loading />}
      {data && !data.items.length && (filtered
        ? <EmptyState title="맞는 자료가 없습니다" action={<Button variant="outline" onClick={() => setQuery({ q: null, type: null, status: null, page: null })}>거르기 지우기</Button>} />
        : <EmptyState title="아직 자료가 없습니다">파일, 글, Q&A를 넣으면 그 내용을 근거로 답합니다. 자료가 없으면 "근거 없음"으로 답합니다.</EmptyState>)}
      {data && data.items.length > 0 && (
        <div className="rounded-xl border bg-card md:px-2">
          <label className="flex items-center gap-2 border-b px-4 py-2.5 text-xs md:hidden">
            <Checkbox checked={selected.length === pageIds.length} onCheckedChange={(v) => (v ? selection.setAll(pageIds) : selection.clear())} />이 쪽의 자료 모두 고르기
          </label>
          <Table>
            <TableHeader className={T_HEAD}>
              <TableRow>
                <TableHead className="w-8"><Checkbox aria-label="이 쪽의 자료 모두 고르기" checked={selected.length === pageIds.length} indeterminate={selected.length > 0 && selected.length < pageIds.length} onCheckedChange={(v) => (v ? selection.setAll(pageIds) : selection.clear())} /></TableHead>
                <TableHead>종류</TableHead><TableHead>이름</TableHead><TableHead>상태</TableHead><TableHead>마지막으로 읽은 때</TableHead><TableHead><span className="sr-only">더보기</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className={T_BODY}>
              {data.items.map((s) => (
                <TableRow key={s.id} className={cn(T_ROW, "max-md:relative max-md:pl-11")}>
                  <TableCell className={cn(CELL, "max-md:absolute max-md:top-3 max-md:left-4")}><Checkbox aria-label={`${s.title} 고르기`} checked={selected.includes(s.id)} onCheckedChange={() => selection.toggle(s.id, BULK_MAX)} /></TableCell>
                  <TableCell className={CELL}><Badge variant="muted">{TYPE_LABEL[s.type]}</Badge></TableCell>
                  <TableCell className={cn(CELL, "max-w-md whitespace-normal")}>
                    <button type="button" className="max-w-full rounded-xs text-left font-semibold break-words outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50" onClick={() => setOpen({ kind: s.type === "web" ? "web" : "view", id: s.id, title: shown(s) })}>{shown(s)}</button>
                    <div className={cn(SMALL, "break-words")}>{summaryOf(s)}</div>
                    {s.errorText && <div className="text-xs break-words text-danger">{s.errorText}</div>}
                    {missingNotes(s.detail).map((n) => <div key={n} className="text-xs break-words text-warning">{n}</div>)}
                    {s.type === "web" && (s.detail as unknown as WebDetail).needsConfirm && (
                      <button type="button" className={cn(LINK, "block text-left text-xs")} onClick={() => setOpen({ kind: "web", id: s.id, title: shown(s) })}>다시 읽은 결과를 적용할지 확인해 주세요</button>
                    )}
                    {s.usingOldContent && <div className="text-xs text-warning">이전 내용으로 답하는 중</div>}
                  </TableCell>
                  <TableCell className={CELL}><span className="flex flex-wrap gap-1"><SourceStatusBadge status={s.status} />{!s.enabled && <Badge variant="outline">꺼짐</Badge>}</span></TableCell>
                  <TableCell className={cn(CELL, "text-xs text-muted-foreground")}><Lb>마지막으로 읽은 때</Lb>{fmtTime(s.lastSyncedAt)}</TableCell>
                  <TableCell className={cn(CELL, "text-right")}><RowMenu agentId={agentId} source={s} open={setOpen} onExport={() => void exportOne(s.id)} /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {data && <Pager page={filters.page} pageSize={data.pageSize} total={data.total} onPage={(p) => setQuery({ page: p === 1 ? null : p }, false)} />}

      {open?.kind === "add" && <AddSourceDialog agentId={agentId} kind={open.type} onClose={() => setOpen(null)} />}
      <WebSourceDialog agentId={agentId} open={open?.kind === "web-add"} onOpenChange={(o) => !o && setOpen(null)} />
      {open?.kind === "view" && <ViewSourceDialog agentId={agentId} sourceId={open.id} onClose={() => setOpen(null)} />}
      {open?.kind === "edit" && <EditSourceDialog agentId={agentId} sourceId={open.id} onClose={() => setOpen(null)} />}
      {open?.kind === "web" && <SheetLikeDialog title={open.title} onClose={() => setOpen(null)}><WebPagesView agentId={agentId} sourceId={open.id} /></SheetLikeDialog>}
      {open?.kind === "rename" && <RenameSourceDialog agentId={agentId} source={open.source} onClose={() => setOpen(null)} />}
      {open?.kind === "delete" && <DeleteSources agentId={agentId} ids={open.ids} name={open.name} onClose={() => setOpen(null)} />}
    </div>
  );
}

function DeleteSources({ agentId, ids, name, onClose }: { agentId: number; ids: number[]; name: string; onClose: () => void }) {
  const act = useAct();
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={`${name}를 지울까요?`} submitLabel="지우기" danger description={DELETE_NOTE}
      onSubmit={async () => { const r = await act<{ deleted: number }>("source_delete", { agentId, sourceIds: ids }); useSelectionStore.getState().clear(); toast(`자료 ${r.deleted}개를 지웠습니다.`); }} />
  );
}

function Filters({ filters }: { filters: { q: string; type: string; status: string; sort: string } }) {
  const [text, setText] = useState(filters.q);
  const submit = (e: FormEvent) => { e.preventDefault(); setQuery({ q: text.trim() || null, page: null }, false); };
  const set = (key: string, v: string, none: string) => setQuery({ [key]: v === none ? null : v, page: null }, false);
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <form onSubmit={submit} role="search" className="flex min-w-48 flex-1 gap-1.5">
        <Input type="search" aria-label="자료 제목 검색" placeholder="제목 검색" maxLength={100} value={text} onChange={(e) => setText(e.target.value)} />
        <Button type="submit" variant="outline" size="icon" aria-label="검색"><Search aria-hidden="true" /></Button>
      </form>
      <SelectBox label="종류로 거르기" value={filters.type || "all"} options={TYPE_FILTER} onChange={(v) => set("type", v, "all")} className="w-32" />
      <SelectBox label="상태로 거르기" value={filters.status || "all"} options={STATUS_FILTER} onChange={(v) => set("status", v, "all")} className="w-32" />
      <SelectBox label="정렬" value={filters.sort} options={SORTS} onChange={(v) => set("sort", v, "updated")} className="w-36" />
    </div>
  );
}

function RowMenu({ agentId, source: s, open, onExport }: { agentId: number; source: SourceItem; open: (o: Open) => void; onExport: () => void }) {
  const act = useAct(), retry = useRetrySource();
  const [busy, wrap] = useBusy();
  const reading = isBusySource(s);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`${s.title} 더보기`} disabled={busy} />}><MoreHorizontal aria-hidden="true" /></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuItem onClick={() => open({ kind: s.type === "web" ? "web" : "view", id: s.id, title: shown(s) })}>{s.type === "web" ? "쪽 목록 보기" : "읽은 글 보기"}</DropdownMenuItem>
        {(s.type === "text" || s.type === "qa") && <DropdownMenuItem disabled={reading} onClick={() => open({ kind: "edit", id: s.id, title: s.title })}>고치기{reading && " (읽는 중)"}</DropdownMenuItem>}
        <DropdownMenuItem disabled={reading} onClick={() => open({ kind: "rename", source: s })}>이름 바꾸기{reading && " (읽는 중)"}</DropdownMenuItem>
        <DropdownMenuItem onClick={() => void wrap(() => act("source_set_enabled", { agentId, sourceId: s.id, enabled: !s.enabled }), s.enabled ? "껐습니다. 바로 검색에서 빠집니다." : "켰습니다.")}>{s.enabled ? "끄기" : "켜기"}</DropdownMenuItem>
        {s.type === "web" && reading && <DropdownMenuItem onClick={() => void wrap(() => act("web_cancel", { agentId, sourceId: s.id }), "읽기를 취소했습니다.")}>읽기 취소</DropdownMenuItem>}
        <DropdownMenuItem disabled={reading} onClick={() => void wrap(() => (s.type === "web" && s.status !== "failed" ? act("web_resync", { agentId, sourceId: s.id }) : retry(agentId, s.id)), "다시 읽습니다.")}>다시 읽기{reading && " (읽는 중)"}</DropdownMenuItem>
        {s.type !== "web" && <DropdownMenuItem onClick={onExport}>내보내기{s.type === "file" ? " (뽑은 글)" : ""}</DropdownMenuItem>}
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={() => open({ kind: "delete", ids: [s.id], name: `"${s.title}" 자료` })}>삭제</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

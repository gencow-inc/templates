/** 대화 목록: 내용 검색, 빠른 거르기, 거르기, 여러 개 지우기. 거르기는 주소에 둔다 */
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Filter, Search, ThumbsDown, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { BULK_MAX, SEARCH_MIN_CHARS, SEARCH_RANGE_MAX_DAYS } from "../../../../gencow/constants";
import { A, EmptyState, ErrorNote, FormDialog, Loading, SMALL, toast } from "../ui";
import { Pager, SelectBox } from "../forms";
import { query, setQuery, useAct, useRead } from "../../lib/hooks";
import { fmtTime } from "../../lib/format";
import { CHANNEL_LABEL } from "../../lib/labels";
import { useSelectionStore } from "../../stores/selectionStore";
import { agentPath } from "../../routes";
import { whoText, type ConversationList as List } from "./types";

const FILTER_KEYS = ["from", "to", "who", "user", "channel", "state", "feedback", "answer", "revised", "fix", "cid"] as const;
type FilterKey = (typeof FILTER_KEYS)[number];
type Filters = Record<FilterKey, string>;
const QUICK_VALUES = ["no_basis", "down"];
const CHOICES: { key: FilterKey; label: string; options: [string, string][] }[] = [
  { key: "who", label: "물은 사람", options: [["", "모두"], ["guest", "게스트"], ["user", "로그인한 사용자"]] },
  { key: "channel", label: "어디서", options: [["", "검색 화면"], ["preview", "미리보기"]] },
  { key: "state", label: "대화 상태", options: [["", "모두"], ["ongoing", "이어지는 중"], ["ended", "끝남"]] },
  { key: "feedback", label: "평가", options: [["", "모두"], ["up", "도움 됨(👍) 있음"], ["down", "도움 안 됨(👎) 있음"]] },
  { key: "answer", label: "답 상태", options: [["", "모두"], ["no_basis", "근거 없음"], ["no_citation", "인용 없음"], ["error", "실패"]] },
  { key: "revised", label: "답 고침", options: [["", "모두"], ["yes", "고친 답 있음"], ["no", "고친 답 없음"]] },
];

/** 검색어와 맞은 곳을 강조한다(HTML 문자열을 만들지 않는다) */
function Highlight({ text, q }: { text: string; q: string | null }) {
  if (!q) return <>{text}</>;
  const out: ReactNode[] = [], low = text.toLowerCase(), needle = q.toLowerCase();
  let from = 0;
  for (let at = low.indexOf(needle); at >= 0 && needle; at = low.indexOf(needle, from)) {
    out.push(text.slice(from, at), <mark key={at}>{text.slice(at, at + needle.length)}</mark>);
    from = at + needle.length;
  }
  out.push(text.slice(from));
  return <>{out}</>;
}

export function ConversationList({ agentId, loc, selectedId }: { agentId: number; loc: string; selectedId: number | null }) {
  const p = query(loc);
  const filters = Object.fromEntries(FILTER_KEYS.map((k) => [k, p.get(k) ?? ""])) as Filters;
  const quick = QUICK_VALUES.includes(p.get("quick") ?? "") ? p.get("quick")! : "";
  const q = (p.get("q") ?? "").trim(), page = Math.max(1, Number(p.get("page")) || 1);
  const active = FILTER_KEYS.filter((k) => filters[k]).length;
  const serverFilters: Record<string, unknown> = {};
  for (const k of FILTER_KEYS) if (filters[k] && k !== "cid") serverFilters[k] = filters[k];
  if (/^[1-9]\d{0,8}$/.test(filters.cid)) serverFilters.conversationId = Number(filters.cid);
  if (quick) serverFilters.quick = quick;
  const { data, error } = useRead<List>("conversation_list", { agentId, filters: serverFilters, page, ...(q ? { q } : {}) });

  const selection = useSelectionStore();
  const scope = `conv:${agentId}:${JSON.stringify(serverFilters)}:${q}:${page}`;
  useEffect(() => { useSelectionStore.getState().use(scope); }, [scope]);
  const pageIds = data?.items.map((c) => c.id) ?? [];
  const chosen = selection.scope === scope ? selection.ids.filter((id) => pageIds.includes(id)) : [];
  const [deleting, setDeleting] = useState(false);
  const act = useAct();

  /** 지금 거르기를 지키고 대화를 고른 주소 */
  const hrefOf = (id: number) => { const next = new URLSearchParams(p); next.set("id", String(id)); next.delete("panel"); next.delete("msg"); return `${agentPath(agentId, "conversations")}?${next}`; };
  const clearAll = () => setQuery({ ...Object.fromEntries(FILTER_KEYS.map((k) => [k, null])), quick: null, q: null, page: null }, false);
  const quickButtons = [["", "전체", data?.quick.all], ["no_basis", "근거 없음", data?.quick.noBasis], ["down", "도움 안 됨", data?.quick.down]] as const;

  return (
    <div className="flex min-w-0 flex-col">
      <div className="flex flex-col gap-2 border-b bg-card p-3">
        <SearchBox key={q} q={q} />
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="빠른 거르기">
          {quickButtons.map(([value, label, n]) => (
            <Button key={value} size="xs" variant={quick === value ? "default" : "outline"} aria-pressed={quick === value} onClick={() => setQuery({ quick: value || null, page: null }, false)}>
              {value === "down" && <ThumbsDown aria-hidden="true" />}{label}{n !== undefined && ` ${n}`}
            </Button>
          ))}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <FilterPopover filters={filters} range={data?.range} active={active} />
          <span className={SMALL}>{filters.cid ? "대화 번호로 찾는 중" : data ? `${data.range.from} ~ ${data.range.to}` : ""}</span>
        </div>
        {filters.fix && <p className="text-xs text-muted-foreground">{filters.fix === "down" ? "도움 안 됨인데 고치지 않은 답이 있는 대화만 보는 중" : "근거 없음인데 고치지 않은 답이 있는 대화만 보는 중"}</p>}
        {(active > 0 || quick || q) && <Button variant="link" size="sm" className="h-auto self-start p-0 text-xs" onClick={clearAll}>검색과 거르기 모두 지우기</Button>}
        {data && data.items.length > 0 && (
          <div className="flex min-h-7 flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-xs">
              <Checkbox checked={chosen.length > 0 && chosen.length === pageIds.length} indeterminate={chosen.length > 0 && chosen.length < pageIds.length} onCheckedChange={(v) => (v ? selection.setAll(pageIds) : selection.clear())} />
              {chosen.length ? `${chosen.length}개 고름` : "이 쪽 모두 고르기"}
            </label>
            {chosen.length > 0 && <Button variant={"danger" as any} size="xs" onClick={() => setDeleting(true)}><Trash2 aria-hidden="true" />지우기</Button>}
          </div>
        )}
      </div>
      <ErrorNote error={error} className="m-3" />
      {!data && !error && <Loading className="p-3" />}
      {data && !data.items.length && <div className="p-3"><EmptyState title="맞는 대화가 없습니다">기본은 최근 7일이고 미리보기 대화는 뺍니다. 거르기를 바꿔 보세요.</EmptyState></div>}
      <ul aria-label="대화 목록" className="flex flex-col divide-y">
        {data?.items.map((c) => (
          <li key={c.id} className={cn("flex items-start gap-2 px-3 py-2.5", c.id === selectedId ? "bg-accent" : "bg-card")}>
            <Checkbox className="mt-1" aria-label={`대화 ${c.id} 고르기`} checked={chosen.includes(c.id)} onCheckedChange={() => selection.toggle(c.id, BULK_MAX)} />
            <A to={hrefOf(c.id)} aria-current={c.id === selectedId ? "true" : undefined} className="block min-w-0 flex-1 rounded-xs outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
              <span className="flex items-baseline justify-between gap-2"><span className="truncate font-semibold">{c.title || "대화"}</span><span className="shrink-0 text-[11px] text-muted-foreground">{fmtTime(c.lastMessageAt)}</span></span>
              <span className="block truncate text-xs text-muted-foreground">{c.match !== null ? <Highlight text={c.match} q={data.q} /> : c.preview || "답 없음"}</span>
              <span className="mt-1 flex flex-wrap items-center gap-1">
                <span className="text-[11px] text-muted-foreground">{whoText(c.who)}{c.channel === "preview" ? ` · ${CHANNEL_LABEL.preview}` : ""}</span>
                {c.badges.noBasis && <Badge variant="warning">근거 없음</Badge>}
                {c.badges.noCitation && <Badge variant="info">인용 없음</Badge>}
                {c.badges.error && <Badge variant="danger">실패</Badge>}
                {c.badges.down && <Badge variant="danger">도움 안 됨</Badge>}
              </span>
            </A>
          </li>
        ))}
      </ul>
      {data && <div className="pb-3"><Pager page={page} pageSize={data.pageSize} total={data.total} onPage={(n) => setQuery({ page: n === 1 ? null : n }, false)} /></div>}
      <FormDialog open={deleting} onOpenChange={setDeleting} title={`대화 ${chosen.length}개를 지울까요?`} submitLabel="지우기" danger
        description="글, 근거, 평가가 바로 지워지고 되돌릴 수 없습니다. 사용량 기록은 남습니다."
        onSubmit={async () => {
          const ids = chosen;
          const r = await act<{ deleted: number }>("conversation_delete", { agentId, conversationIds: ids });
          selection.clear();
          toast(`대화 ${r.deleted}개를 지웠습니다.`);
          if (selectedId && ids.includes(selectedId)) setQuery({ id: null, panel: null, msg: null });
        }} />
    </div>
  );
}

function SearchBox({ q }: { q: string }) {
  const [text, setText] = useState(q), [problem, setProblem] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const v = text.trim();
    if (v && [...v].length < SEARCH_MIN_CHARS) return setProblem(true);
    setQuery({ q: v || null, page: null }, false);
  };
  return (
    <form role="search" onSubmit={submit} className="flex flex-col gap-1">
      <div className="flex gap-1.5">
        <Input type="search" aria-label="대화 내용 검색" placeholder="대화 내용 검색" maxLength={200} value={text} onChange={(e) => { setText(e.target.value); setProblem(false); }} />
        <Button type="submit" variant="outline" size="icon" aria-label="검색"><Search aria-hidden="true" /></Button>
      </div>
      {problem && <p role="alert" className="text-xs text-danger">검색어는 {SEARCH_MIN_CHARS}글자 이상이어야 합니다.</p>}
    </form>
  );
}

function FilterPopover({ filters, range, active }: { filters: Filters; range?: { from: string; to: string }; active: number }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button variant="outline" size="sm" />}><Filter aria-hidden="true" />거르기{active > 0 && <Badge variant="info">{active}</Badge>}</PopoverTrigger>
      <PopoverContent align="start" className="max-h-[min(34rem,var(--available-height))] w-[min(20rem,calc(100vw-1.5rem))] overflow-y-auto p-3">
        <PopoverTitle>거르기</PopoverTitle>
        <FilterForm filters={filters} range={range} close={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

function FilterForm({ filters, range, close }: { filters: Filters; range?: { from: string; to: string }; close: () => void }) {
  const [v, setV] = useState<Filters>(() => ({ ...filters, from: filters.from || range?.from || "", to: filters.to || range?.to || "" }));
  const touchedDates = v.from !== (filters.from || range?.from || "") || v.to !== (filters.to || range?.to || "") || !!filters.from || !!filters.to;
  const days = v.from && v.to ? Math.round((Date.parse(v.to) - Date.parse(v.from)) / 86_400_000) + 1 : 1;
  const problem = days < 1 ? "시작일이 끝나는 날보다 늦습니다." : days > SEARCH_RANGE_MAX_DAYS ? `기간은 ${SEARCH_RANGE_MAX_DAYS}일까지입니다.` : null;
  const set = (k: FilterKey, value: string) => setV((x) => ({ ...x, [k]: value }));
  const apply = (e: FormEvent) => {
    e.preventDefault(); if (problem) return;
    const next: Record<string, string | null> = Object.fromEntries(FILTER_KEYS.map((k) => [k, v[k].trim() || null]));
    if (!touchedDates) { next.from = null; next.to = null; }
    setQuery({ ...next, page: null }, false); close();
  };
  const text = (k: FilterKey, label: string, props: React.ComponentProps<typeof Input>) => <Label className="flex min-w-0 flex-col items-start gap-1 text-xs">{label}<Input {...props} value={v[k]} onChange={(e) => set(k, e.target.value)} /></Label>;
  return (
    <form onSubmit={apply} className="flex flex-col gap-2.5">
      <div className="grid grid-cols-2 gap-2">{text("from", "시작일", { type: "date" })}{text("to", "끝나는 날", { type: "date" })}</div>
      {problem && <p role="alert" className="text-xs text-danger">{problem}</p>}
      {CHOICES.map((c) => (
        <div key={c.key} className="flex flex-col gap-1">
          <span aria-hidden="true" className="text-xs font-medium">{c.label}</span>
          <SelectBox size="sm" className="w-full" label={c.label} value={v[c.key] || "-"} options={c.options.map(([value, label]) => ({ value: value || "-", label }))} onChange={(x) => set(c.key, x === "-" ? "" : x)} />
        </div>
      ))}
      {text("user", "사용자 이름이나 이메일 (일부)", { maxLength: 254 })}
      {text("cid", "대화 번호 (정확히. 다른 조건은 보지 않음)", { inputMode: "numeric", maxLength: 9 })}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={!!problem}>적용</Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => { setQuery({ ...Object.fromEntries(FILTER_KEYS.map((k) => [k, null])), page: null }, false); close(); }}>모두 지우기</Button>
      </div>
    </form>
  );
}

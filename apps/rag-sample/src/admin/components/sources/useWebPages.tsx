/**
 * `web_pages`는 탭마다 한 번에 200줄(WEB_PAGE_TAB_SIZE)을 준다. 경로 트리, 폴더 체크, 고른 수는 모든 줄이 있어야 맞으므로
 * 세 탭의 모든 쪽을 읽는다. 읽기 하나가 구성요소 하나다(`loaders`를 화면에 함께 그린다).
 * 읽는 중에는 첫 읽기만 다시 부르고, 끝나는 순간에 모두 다시 읽는다.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { POLL_INGEST_MS } from "../../../../gencow/constants";
import { bump, useRead, type ActError } from "../../lib/hooks";
import type { WebPageItem, WebPages, WebTab } from "./web";

type Loaded = { data?: WebPages; error?: ActError };
type LoaderProps = { agentId: number; sourceId: number; tab: WebTab; page: number; pollMs?: number | null; onLoad: (key: string, v: Loaded | null) => void };

function PageLoader({ agentId, sourceId, tab, page, pollMs, onLoad }: LoaderProps) {
  const { data, error } = useRead<WebPages>("web_pages", { agentId, sourceId, tab, page }, { pollMs });
  const key = `${tab}:${page}`;
  // 통신 오류는 그릴 때마다 새 객체라 내용으로 견준다
  useEffect(() => { onLoad(key, { data, error }); }, [key, data, error?.code, error?.message, onLoad]);
  useEffect(() => () => onLoad(key, null), [key, onLoad]);
  return null;
}

export function isReading(p: WebPages["progress"]) { return p.discovering || p.status === "queued" || p.status === "processing"; }

export function useWebPages(agentId: number, sourceId: number) {
  const [loaded, setLoaded] = useState<Record<string, Loaded>>({});
  const onLoad = useCallback((key: string, v: Loaded | null) => setLoaded((prev) => {
    if (!v) { if (!(key in prev)) return prev; const next = { ...prev }; delete next[key]; return next; }
    const old = prev[key];
    if (old && old.data === v.data && old.error?.code === v.error?.code && old.error?.message === v.error?.message) return prev;
    return { ...prev, [key]: v };
  }), []);

  const head = loaded["ok:1"]?.data;
  const busy = !!head && isReading(head.progress);
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy) bump();
    wasBusy.current = busy;
  }, [busy]);

  const wanted: { tab: WebTab; page: number }[] = [{ tab: "ok", page: 1 }];
  if (head) {
    for (const tab of ["ok", "failed", "excluded"] as const) {
      const pages = Math.ceil(head.tabs[tab] / head.pageSize);
      for (let page = tab === "ok" ? 2 : 1; page <= pages; page++) wanted.push({ tab, page });
    }
  }

  const rows: Record<WebTab, WebPageItem[]> = { ok: [], failed: [], excluded: [] };
  const seen = new Set<number>();
  let ready = 0, error: ActError | undefined;
  for (const w of wanted) {
    const v = loaded[`${w.tab}:${w.page}`];
    error ??= v?.error;
    if (!v?.data) continue;
    ready++;
    // 다시 읽는 사이에 탭을 옮긴 줄이 두 번 오면 한 번만 센다
    for (const item of v.data.items) if (!seen.has(item.documentId)) { seen.add(item.documentId); rows[w.tab].push(item); }
  }

  // 탭이 새로 생겨 읽기가 늘 때 목록이 사라지지 않게, 다 읽기 전에는 앞의 온전한 목록을 보인다. 적용은 `complete`일 때만 한다
  const complete = !!head && ready === wanted.length;
  const full = useRef<Record<WebTab, WebPageItem[]> | null>(null);
  if (complete) full.current = rows;

  const loaders = wanted.map((w) => (
    <PageLoader key={`${w.tab}:${w.page}`} agentId={agentId} sourceId={sourceId} tab={w.tab} page={w.page} onLoad={onLoad}
      pollMs={w.tab === "ok" && w.page === 1 && busy ? POLL_INGEST_MS : null} />
  ));
  return { loaders, head, rows: complete ? rows : full.current ?? rows, error, busy, complete, listed: complete || !!full.current, progressText: `${ready} / ${wanted.length}` };
}

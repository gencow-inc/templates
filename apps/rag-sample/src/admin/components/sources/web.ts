/** 웹 자료의 화면이 쓰는 모양(gencow/actions/web-sources.ts, sources.ts가 돌려주는 값)과 경로 트리. 트리는 화면에서만 만든다 */
export type WebTab = "ok" | "failed" | "excluded";
export type WebPageItem = {
  documentId: number; url: string; title: string; fetchState: string; stateText: string;
  partial: boolean; charCount: number; selected: boolean; selectable: boolean;
};
export type WebOptions = { mode: "page" | "crawl"; url: string; include: string[]; exclude: string[]; includeQuery: boolean; render: "auto" | "always"; depth: number | null };
export type WebPages = {
  items: WebPageItem[]; total: number; page: number; pageSize: number; tabs: Record<WebTab, number>; config: WebOptions;
  progress: { status: string; discovering: boolean; read: number; found: number; capped: boolean; error: string | null; errorText: string | null };
  confirm: { lost: number; message: string } | null;
  selectedChars: number; limits: { chars: number; used: number }; lastSyncedAt: string | null;
};
/** `source_list`의 웹 자료 `detail` */
export type WebDetail = {
  url: string; mode: "page" | "crawl"; pages: number; found: number; failed: number; excluded: number;
  collecting: boolean; read: number; capped: boolean; needsConfirm: boolean;
};
export const MODE_LABEL = { crawl: "링크 따라가기", page: "한 쪽" } as const;

const decode = (s: string) => { try { return decodeURI(s); } catch { return s; } };
/** 화면에 보이는 경로(질의와 해시 포함). 한글 경로는 풀어서 보인다 */
export function pathLabel(url: string): string {
  try { const u = new URL(url); return decode(`${u.pathname}${u.search}${u.hash}`); } catch { return url; }
}
/** 자료 이름: 주소로 만든 이름에 %EC…처럼 인코딩된 한글이 있으면 풀어서 보인다 */
export const readableTitle = decode;
/** 주소 검색: 저장된 주소, 풀어 쓴 주소, 쪽 제목을 본다 */
export function matches(item: WebPageItem, q: string): boolean {
  const needle = q.trim().toLowerCase();
  return !needle || [item.url, decode(item.url), item.title].some((s) => s.toLowerCase().includes(needle));
}

export type WebSort = "url" | "chars";
export type TreeFolder = { kind: "folder"; path: string; name: string; chars: number; pages: WebPageItem[]; children: TreeNode[] };
export type TreeNode = TreeFolder | { kind: "page"; path: string; chars: number; item: WebPageItem };
type Draft = { name: string; path: string; own: WebPageItem[]; kids: Map<string, Draft> };

const draft = (name: string, path: string): Draft => ({ name, path, own: [], kids: new Map() });
const leaf = (item: WebPageItem): TreeNode => ({ kind: "page", path: pathLabel(item.url), chars: item.charCount, item });
const byPath = (a: TreeNode, b: TreeNode) => a.path.localeCompare(b.path, "ko");
const order = (sort: WebSort) => (sort === "chars" ? (a: TreeNode, b: TreeNode) => b.chars - a.chars || byPath(a, b) : byPath);

/** 아래에 다른 쪽이 있는 경로만 폴더가 된다. 폴더 주소의 쪽은 그 폴더 안에 둔다 */
function finish(d: Draft, sort: WebSort): TreeNode[] {
  if (!d.kids.size) return d.own.map(leaf);
  let { name, path, own, kids } = d;
  // 쪽 없이 폴더 하나만 든 폴더는 이름을 이어 한 줄로 보인다
  while (!own.length && kids.size === 1) {
    const only: Draft = [...kids.values()][0];
    if (!only.kids.size) break;
    ({ path, own, kids } = only); name = `${name}/${only.name}`;
  }
  const children = [...own.map(leaf), ...[...kids.values()].flatMap((k) => finish(k, sort))].sort(order(sort));
  const pages = children.flatMap((c) => (c.kind === "folder" ? c.pages : [c.item]));
  return [{ kind: "folder", path, name, children, pages, chars: pages.reduce((n, p) => n + p.charCount, 0) }];
}

/** 쪽 주소의 경로를 `/`로 나눠 묶는다. 맨 위(`/`)는 폴더로 만들지 않는다 */
export function buildTree(items: WebPageItem[], sort: WebSort): TreeNode[] {
  const root = draft("", "");
  for (const item of items) {
    let segments: string[] = [];
    try { segments = new URL(item.url).pathname.split("/").filter(Boolean); } catch { /* 주소 꼴이 아니면 맨 위에 둔다 */ }
    let at = root;
    for (const raw of segments) {
      const name = decode(raw);
      let next = at.kids.get(name);
      if (!next) { next = draft(name, `${at.path}/${name}`); at.kids.set(name, next); }
      at = next;
    }
    at.own.push(item);
  }
  return [...root.own.map(leaf), ...[...root.kids.values()].flatMap((k) => finish(k, sort))].sort(order(sort));
}

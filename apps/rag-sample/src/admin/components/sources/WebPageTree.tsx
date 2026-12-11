/** 가져온 쪽의 경로 트리: 폴더마다 쪽 수와 글자 수, 접기, 폴더 체크는 아래의 고를 수 있는 쪽 전부 */
import { useId } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import { Loading, SMALL } from "../ui";
import { fmtNum } from "../../lib/format";
import { pathLabel, type TreeFolder, type TreeNode, type WebPageItem } from "./web";

export type TreeProps = {
  isSelected: (item: WebPageItem) => boolean; onSelect: (items: WebPageItem[], value: boolean) => void; locked: boolean;
  isCollapsed: (path: string) => boolean; onToggle: (path: string) => void;
  openText: number | null; onOpenText: (id: number | null) => void;
  /** 읽은 글. 아직 불러오는 중이면 undefined */
  textOf: (id: number) => string | undefined; textError?: string;
};

export function checkState(items: WebPageItem[], isSelected: TreeProps["isSelected"]) {
  const pickable = items.filter((i) => i.selectable), on = pickable.filter(isSelected).length;
  return { pickable, checked: pickable.length > 0 && on === pickable.length, indeterminate: on > 0 && on < pickable.length };
}

export function WebPageTree({ nodes, depth = 0, label, ...props }: TreeProps & { nodes: TreeNode[]; depth?: number; label?: string }) {
  return (
    // 좁은 폭에서 깊은 경로가 밀려나지 않게 몇 단계 아래로는 들여쓰기를 멈춘다
    <ul aria-label={label} className={cn("flex min-w-0 flex-col", depth > 0 && depth < 5 && "ml-2 border-l pl-2")}>
      {nodes.map((n) => (n.kind === "folder"
        ? <FolderRow key={`f:${n.path}`} node={n} depth={depth} {...props} />
        : <PageRow key={n.item.documentId} item={n.item} {...props} />))}
    </ul>
  );
}

function FolderRow({ node, depth, ...props }: TreeProps & { node: TreeFolder; depth: number }) {
  const collapsed = props.isCollapsed(node.path), state = checkState(node.pages, props.isSelected);
  const Icon = collapsed ? ChevronRight : ChevronDown;
  return (
    <li className="min-w-0">
      <div className="flex items-start gap-2 py-1.5">
        <Checkbox className="mt-1" aria-label={`${node.path} 폴더의 쪽 모두 고르기`} checked={state.checked} indeterminate={state.indeterminate} disabled={props.locked || !state.pickable.length} onCheckedChange={(v) => props.onSelect(state.pickable, !!v)} />
        <Button type="button" variant="ghost" size="icon-xs" aria-label={`${node.path} 폴더 ${collapsed ? "펼치기" : "접기"}`} aria-expanded={!collapsed} onClick={() => props.onToggle(node.path)}><Icon aria-hidden="true" /></Button>
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-2">
          <span className="min-w-0 font-mono text-sm font-semibold break-all">{node.name}/</span>
          <span className={cn(SMALL, "tabular-nums")}>{fmtNum(node.pages.length)}쪽 · {fmtNum(node.chars)}자</span>
        </div>
      </div>
      {!collapsed && <WebPageTree nodes={node.children} depth={depth + 1} {...props} />}
    </li>
  );
}

/** 상태 글 가운데 배지나 탭으로 이미 알 수 있는 것은 되풀이하지 않는다 */
const PLAIN = new Set(["읽었습니다", "일부만 읽었습니다"]);

function PageRow({ item, isSelected, onSelect, locked, openText, onOpenText, textOf, textError }: TreeProps & { item: WebPageItem }) {
  const id = useId(), path = pathLabel(item.url) || item.title, open = openText === item.documentId;
  const readable = item.fetchState === "ok" || item.fetchState === "partial";
  const text = open ? textOf(item.documentId) : undefined;
  return (
    <li className="min-w-0 border-b py-1.5 last:border-b-0">
      <div className="flex items-start gap-2">
        <Checkbox className="mt-1" aria-label={`${path} 고르기`} aria-describedby={`${id}-s`} checked={isSelected(item)} disabled={locked || !item.selectable} onCheckedChange={(v) => onSelect([item], !!v)} />
        <div className="min-w-0 flex-1">
          <div className="font-mono text-sm break-all">{path}</div>
          {item.title && item.title !== path && <div className={cn(SMALL, "break-words")}>{item.title}</div>}
          <div id={`${id}-s`} className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {item.partial && <Badge variant="warning">일부만 읽음</Badge>}
            {item.charCount > 0 && <span className={cn(SMALL, "tabular-nums")}>{fmtNum(item.charCount)}자</span>}
            {!PLAIN.has(item.stateText) && <span className={cn("min-w-0 text-xs break-words", readable || item.fetchState === "excluded" ? "text-muted-foreground" : "text-warning")}>{item.stateText}</span>}
          </div>
        </div>
        {readable && <Button type="button" variant="ghost" size="xs" aria-label={`${path} 읽은 글 ${open ? "닫기" : "보기"}`} aria-expanded={open} onClick={() => onOpenText(open ? null : item.documentId)}>{open ? "글 닫기" : "글 보기"}</Button>}
      </div>
      {open && readable && (
        <div className="mt-1.5 pl-6">
          {textError ? <p role="alert" className="text-xs text-danger">{textError}</p>
            : text === undefined ? <Loading />
              : <div tabIndex={0} role="region" aria-label={`${path}의 읽은 글`} className="max-h-64 overflow-y-auto rounded-lg border bg-muted/40 p-3 text-sm break-words whitespace-pre-wrap outline-none focus-visible:ring-3 focus-visible:ring-ring/50">{text || "아직 읽은 글이 없습니다."}</div>}
        </div>
      )}
    </li>
  );
}

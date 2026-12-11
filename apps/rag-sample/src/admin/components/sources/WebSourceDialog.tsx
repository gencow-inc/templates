/** 웹사이트 추가: 읽을 범위를 정하고 "쪽 찾기" → 같은 창에서 찾은 쪽을 골라 읽기를 시작한다. 닫아도 찾기는 계속되고 자료 줄에서 이어 고른다 */
import { useState } from "react";
import { SheetLikeDialog } from "./SourceDialogs";
import { WebOptionsForm } from "./WebOptionsForm";
import { WebPagesView } from "./WebPagesView";

type Props = { agentId: number; open: boolean; onOpenChange: (open: boolean) => void };

export function WebSourceDialog({ open, ...rest }: Props) {
  return open ? <AddWebsite {...rest} /> : null;
}

function AddWebsite({ agentId, onOpenChange }: Omit<Props, "open">) {
  const [sourceId, setSourceId] = useState<number | null>(null);
  return (
    <SheetLikeDialog title={sourceId === null ? "웹사이트 추가" : "찾은 쪽 고르기"} description={sourceId === null ? "공개된 웹페이지를 찾은 다음, 읽을 쪽을 고릅니다." : undefined} onClose={() => onOpenChange(false)}>
      {sourceId === null
        ? <WebOptionsForm agentId={agentId} onStarted={setSourceId} />
        : <WebPagesView agentId={agentId} sourceId={sourceId} onApplied={() => onOpenChange(false)} />}
    </SheetLikeDialog>
  );
}

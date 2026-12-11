/** 대화의 상세 */
import type { ReactNode } from "react";
import { MODEL_LABEL, type ModelTier } from "../../../../gencow/lib/config";
import { H2 } from "../ui";
import { CopyButton } from "../forms";
import { fmtNum, fmtTime } from "../../lib/format";
import { CHANNEL_LABEL } from "../../lib/labels";
import { STATE_LABEL, whoText, type ConversationDetail } from "./types";

const END_REASON: Record<string, string> = { idle: "오래 쉬어서 끝남", visitor: "새 대화를 시작해 끝남" };

export function DetailPanel({ conversation: c }: { conversation: ConversationDetail }) {
  const rows: [string, ReactNode][] = [
    ["물은 사람", <>{whoText(c.who)}{c.who.kind === "user" && c.who.name && <span className="block text-xs break-all text-muted-foreground">{c.who.email}</span>}</>],
    ["어디서", CHANNEL_LABEL[c.channel] ?? c.channel],
    ["상태", `${STATE_LABEL[c.state]}${c.endReason ? ` · ${END_REASON[c.endReason] ?? "그 밖의 까닭"}` : ""}`],
    ["글 수", fmtNum(c.messageCount)],
    ["시작", fmtTime(c.startedAt)],
    ["마지막 활동", fmtTime(c.lastMessageAt)],
    ["대화 번호", <span className="flex flex-wrap items-center gap-2"><span className="tabular-nums">{c.id}</span><CopyButton text={String(c.id)} ariaLabel="대화 번호 복사" /></span>],
    ["모델 등급", c.modelTiers.length ? c.modelTiers.map((t) => MODEL_LABEL[t as ModelTier] ?? t).join(", ") : "—"],
    ["토큰", `입력 ${fmtNum(c.tokens.input)} · 출력 ${fmtNum(c.tokens.output)}`],
  ];
  return (
    <div className="flex flex-col gap-3 p-3">
      <h2 className={H2}>상세</h2>
      <dl className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-2 gap-y-2">{rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="min-w-0 break-words">{v}</dd></div>)}</dl>
    </div>
  );
}

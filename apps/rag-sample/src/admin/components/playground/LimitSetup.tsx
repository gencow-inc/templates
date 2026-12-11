/** 앱 전체 하루 한도가 비어 있으면 미리보기도 AI를 부르지 않는다(LIMIT_NOT_SET). 여기서 바로 정할 수 있다 */
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DAILY_LIMIT_MAX } from "../../../../gencow/constants";
import { Note, useBusy } from "../ui";
import { useAct } from "../../lib/hooks";

export function LimitSetup() {
  const act = useAct();
  const [value, setValue] = useState("");
  const [busy, wrap] = useBusy();
  const n = Number(value), ok = Number.isInteger(n) && n >= 1 && n <= DAILY_LIMIT_MAX;
  const submit = (e: FormEvent) => { e.preventDefault(); if (ok) void wrap(() => act("settings_update", { dailyAnswerLimit: n }), "앱 하루 한도를 정했습니다."); };
  return (
    <Note tone="warning" role="status">
      <strong>앱 전체의 하루 답변 한도가 정해지지 않았습니다.</strong> 한도가 없으면 AI를 부르지 않습니다.
      <form onSubmit={submit} className="mt-2 flex flex-wrap items-center gap-2">
        <Label htmlFor="app-limit" className="text-xs">앱 전체 하루 답변 한도</Label>
        <Input id="app-limit" type="number" inputMode="numeric" min={1} max={DAILY_LIMIT_MAX} className="w-32 bg-background text-foreground" value={value} onChange={(e) => setValue(e.target.value)} />
        <Button type="submit" size="sm" disabled={busy || !ok}>저장 (바로 적용)</Button>
      </form>
    </Note>
  );
}

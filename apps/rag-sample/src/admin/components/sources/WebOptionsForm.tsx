/** 읽을 범위: 방식, 시작 주소, 넣을·뺄 경로, 읽는 방식, 공개 확인. 새로 넣기와 "다시 찾기"가 같이 쓴다 */
import { useId, useState, type FormEvent } from "react";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { WEB_DEPTH_MAX, WEB_MAX_PAGES, WEB_RULES_MAX, WEB_URL_MAX } from "../../../../gencow/constants";
import { ErrorNote, Note, SMALL } from "../ui";
import { Segmented, SwitchRow } from "../forms";
import { errText, useAct } from "../../lib/hooks";
import { PUBLIC_WARNING } from "./status";
import { MODE_LABEL, readableTitle, type WebOptions } from "./web";

const MODES = [{ value: "crawl", label: MODE_LABEL.crawl }, { value: "page", label: MODE_LABEL.page }];
const linesOf = (text: string) => text.split("\n").map((s) => s.trim()).filter(Boolean);
const CODE = "rounded-xs bg-muted px-1 font-mono break-all";

export function WebOptionsForm({ agentId, sourceId, initial, disabled, disabledReason, onStarted }: {
  agentId: number; sourceId?: number; initial?: WebOptions; disabled?: boolean; disabledReason?: string; onStarted: (sourceId: number) => void;
}) {
  const act = useAct(), id = useId();
  const [mode, setMode] = useState<WebOptions["mode"]>(initial?.mode ?? "crawl");
  const [url, setUrl] = useState(initial?.url ?? "");
  const [include, setInclude] = useState(initial?.include.join("\n") ?? ""), [exclude, setExclude] = useState(initial?.exclude.join("\n") ?? "");
  const [includeQuery, setIncludeQuery] = useState(initial?.includeQuery ?? false);
  const [depth, setDepth] = useState(String(initial?.depth ?? 0));
  const [browser, setBrowser] = useState(initial?.render === "always");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const crawl = mode === "crawl";
  const rules = { include: crawl ? linesOf(include) : [], exclude: crawl ? linesOf(exclude) : [] };
  const ruleProblem = [rules.include, rules.exclude].some((r) => r.length > WEB_RULES_MAX)
    ? `넣을 경로와 뺄 경로는 각각 ${WEB_RULES_MAX}줄까지입니다.`
    : [...rules.include, ...rules.exclude].some((r) => r.length > WEB_URL_MAX) ? `경로 한 줄은 ${WEB_URL_MAX.toLocaleString("ko-KR")}자까지입니다.` : null;
  const blocked = busy || disabled || !confirmed || !url.trim() || !!ruleProblem;

  const submit = async (e: FormEvent) => {
    e.preventDefault(); if (blocked) return;
    setBusy(true); setError(null);
    try {
      const r = await act<{ sourceId: number }>("web_discover", {
        agentId, ...(sourceId === undefined ? {} : { sourceId }), mode, url: url.trim(), ...rules, includeQuery, render: browser ? "always" : "auto", ...(crawl && Number(depth) > 0 ? { depth: Number(depth) } : {}),
      });
      onStarted(r.sourceId);
    } catch (err) { setError(errText(err)); } finally { setBusy(false); }
  };

  return (
    <form onSubmit={submit} className="flex min-w-0 flex-col gap-4">
      <Segmented label="읽는 방식" value={mode} options={MODES} onChange={(v) => setMode(v as WebOptions["mode"])} />
      <Field>
        <FieldLabel htmlFor={`${id}-url`}>시작 주소</FieldLabel>
        <Input id={`${id}-url`} required inputMode="url" autoComplete="off" spellCheck={false} maxLength={WEB_URL_MAX} placeholder="https://www.example.com/help" className="font-mono" value={url} onChange={(e) => setUrl(e.target.value)} onBlur={() => setUrl((v) => readableTitle(v.trim()))} />
        <FieldDescription>{crawl ? "이 주소부터 쪽 안의 링크를 따라갑니다. 시작 주소와 같은 호스트만 읽습니다." : "이 주소의 쪽 하나만 읽습니다."}</FieldDescription>
      </Field>
      {crawl && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor={`${id}-in`}>넣을 경로 (한 줄에 하나)</FieldLabel>
              <Textarea id={`${id}-in`} rows={3} spellCheck={false} aria-describedby={`${id}-rules`} placeholder="/help/*" className="max-h-40 font-mono" value={include} onChange={(e) => setInclude(e.target.value)} />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-ex`}>뺄 경로 (한 줄에 하나)</FieldLabel>
              <Textarea id={`${id}-ex`} rows={3} spellCheck={false} aria-describedby={`${id}-rules`} placeholder="/help/event/*" className="max-h-40 font-mono" value={exclude} onChange={(e) => setExclude(e.target.value)} />
            </Field>
          </div>
          <p id={`${id}-rules`} className={SMALL}>
            <code className={CODE}>*</code>는 아무 글자나 뜻합니다. 시작 <code className={CODE}>/help/*</code>, 끝 <code className={CODE}>*/print</code>, 포함 <code className={CODE}>*event*</code>, 정확히 <code className={CODE}>/help</code>. 정규식은 받지 않습니다. 넣을 경로가 비면 모두 넣고, 뺄 경로가 우선합니다. 시작 주소는 규칙과 상관없이 읽습니다.
          </p>
          {ruleProblem && <p role="alert" className="text-xs text-danger">{ruleProblem}</p>}
          <div className="space-y-1.5">
            <Segmented label="링크 따라갈 깊이" value={depth} options={[{ value: "0", label: "제한 없음" }, ...Array.from({ length: WEB_DEPTH_MAX }, (_, i) => ({ value: String(i + 1), label: `${i + 1}단계` }))]} onChange={setDepth} />
            <p className={SMALL}>시작 쪽에서 링크를 몇 번까지 따라갈지 정합니다. <b>1단계</b>는 시작 쪽과 그 쪽에 걸린 쪽까지입니다. 정하면 사이트맵은 보지 않고 링크만 따라갑니다. 제한 없음은 쪽 상한까지 읽습니다.</p>
          </div>
          <SwitchRow label="질의 문자열 구분" description="켜면 ? 뒤가 다른 주소를 서로 다른 쪽으로 읽습니다." checked={includeQuery} onChange={setIncludeQuery} />
        </>
      )}
      <div className="flex flex-col gap-1">
        <Label className="flex items-start gap-2 leading-snug"><Checkbox checked={browser} onCheckedChange={(v) => setBrowser(!!v)} aria-describedby={`${id}-br`} />항상 브라우저로 읽기</Label>
        <p id={`${id}-br`} className={`${SMALL} pl-6`}>끄면 글이 거의 없는 쪽만 브라우저로 한 번 더 읽습니다.</p>
      </div>
      <div className={SMALL}>
        <p>사이트의 robots.txt를 따르고, 로그인이 필요한 쪽은 읽지 못합니다.{crawl && ` 한 번에 ${WEB_MAX_PAGES}쪽까지 읽습니다(임시값).`}</p>
        <p className="mt-1">Cloudflare가 읽고, 식별 이름은 <code className={CODE}>CloudflareBrowserRenderingCrawler</code>입니다. 사이트가 자동 읽기를 막으면 사이트 관리자에게 이 이름을 허용 목록에 넣어 달라고 요청하세요. 링크 따라가기는 사이트맵도 봅니다.</p>
      </div>
      <Note tone="warning">{PUBLIC_WARNING}</Note>
      <Label className="flex items-start gap-2 rounded-lg border bg-card p-3 leading-snug">
        <Checkbox checked={confirmed} onCheckedChange={(v) => setConfirmed(!!v)} className="mt-0.5" />
        <span>누구나 볼 수 있는 공개 자료이고, 질문하는 사람에게 알려져도 되는 것만 읽겠습니다.</span>
      </Label>
      <ErrorNote error={error} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={blocked}><Search aria-hidden="true" />{sourceId === undefined ? "쪽 찾기" : "쪽 다시 찾기"}</Button>
        {disabled && disabledReason ? <span className={SMALL}>{disabledReason}</span> : !confirmed && <span className={SMALL}>위의 공개 확인에 체크해야 합니다.</span>}
      </div>
    </form>
  );
}

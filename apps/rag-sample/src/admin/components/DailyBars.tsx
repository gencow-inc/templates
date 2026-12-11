/**
 * 날짜별 막대(차트 라이브러리 없이 요소의 높이로 그린다). 같은 값의 표를 함께 둔다.
 * 색만으로 구분하지 않도록 범례에 이름을 적고, 가리킨 날의 값을 글로 보여 준다. 색은 테마의 이름만 쓴다.
 */
import { useState } from "react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { SMALL } from "./ui";

export type Series = { key: string; label: string; className: string };
export type Day = { date: string } & Record<string, number | string>;
const md = (d: string) => `${Number(d.slice(5, 7))}.${Number(d.slice(8, 10))}`;

export function DailyBars({ days, series, label }: { days: Day[]; series: Series[]; label: string }) {
  const [at, setAt] = useState<number | null>(null);
  const total = (d: Day) => series.reduce((n, s) => n + Number(d[s.key]), 0);
  const max = Math.max(1, ...days.map(total));
  const describe = (d: Day) => `${d.date} · ${series.map((s) => `${s.label} ${Number(d[s.key]).toLocaleString("ko-KR")}`).join(" · ")}`;
  const picked = at === null ? null : days[at];
  const ticks = days.length > 2 ? [0, Math.floor((days.length - 1) / 2), days.length - 1] : days.map((_, i) => i);
  const dense = days.length > 62;
  return (
    <div className="min-w-0">
      {series.length > 1 && (
        <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs" aria-label="범례">
          {series.map((s) => <li key={s.key} className="flex items-center gap-1.5"><span aria-hidden="true" className={cn("size-2.5 rounded-xs", s.className)} />{s.label}</li>)}
        </ul>
      )}
      <div className={cn(SMALL, "min-h-4 tabular-nums")} aria-hidden="true">{picked ? describe(picked) : `가장 많은 날 ${Math.max(0, ...days.map(total)).toLocaleString("ko-KR")}`}</div>
      <div role="img" aria-label={`${label}. 같은 값을 아래 표로 볼 수 있습니다.`} className={cn("mt-1 flex h-40 items-stretch overflow-hidden border-b", dense ? "gap-0" : "gap-0.5")} onMouseLeave={() => setAt(null)}>
        {days.map((d, i) => (
          <div key={d.date} title={describe(d)} className={cn("flex min-w-0 flex-1 flex-col-reverse items-center gap-0.5", at === i && "bg-muted")} onMouseEnter={() => setAt(i)} onClick={() => setAt(i)}>
            {series.map((s, k) => {
              const v = Number(d[s.key]);
              if (!v) return null;
              const top = series.slice(k + 1).every((x) => !Number(d[x.key]));
              return <div key={s.key} className={cn("w-full max-w-6", s.className, top && !dense && "rounded-t-sm")} style={{ height: `${(v / max) * 94}%`, minHeight: 2 }} />;
            })}
          </div>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[11px] tabular-nums text-muted-foreground" aria-hidden="true">{ticks.map((i) => <span key={i}>{md(days[i].date)}</span>)}</div>
      <details className="mt-2">
        <summary className="w-fit rounded-xs text-xs font-medium text-primary underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50">표로 보기</summary>
        <div className="mt-2 max-h-72 overflow-y-auto rounded-lg border" tabIndex={0} role="region" aria-label={`${label} 표`}>
          <Table>
            <TableHeader><TableRow><TableHead>날짜</TableHead>{series.map((s) => <TableHead key={s.key} className="text-right">{s.label}</TableHead>)}</TableRow></TableHeader>
            <TableBody>
              {days.map((d) => <TableRow key={d.date}><TableCell className="tabular-nums">{d.date}</TableCell>{series.map((s) => <TableCell key={s.key} className="text-right tabular-nums">{Number(d[s.key]).toLocaleString("ko-KR")}</TableCell>)}</TableRow>)}
            </TableBody>
          </Table>
        </div>
      </details>
    </div>
  );
}

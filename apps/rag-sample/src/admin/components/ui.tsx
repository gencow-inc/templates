/**
 * 관리 화면의 공통 조각. 기본 구성요소는 src/components/ui/(shadcn/ui, Base UI)를 쓰고, 여기는 이 앱의 문구와 규칙에 맞춰 묶은 것이다.
 * 색 값을 직접 적지 않는다(styles.css의 변수 이름만).
 */
import { useState, type FormEvent, type ReactNode } from "react";
import { Check, CircleAlert, Info, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { go } from "../lib/hooks";
import { errText, type ActError } from "../lib/hooks";

export { toast };
export const PAGE = "mx-auto w-full max-w-6xl p-4 md:px-8 md:py-6";
export const PAGE_NARROW = "mx-auto w-full max-w-3xl p-4 md:px-8 md:py-6";
export const H1 = "text-xl font-semibold tracking-tight";
export const H2 = "text-base font-semibold";
export const SUB = "text-sm text-muted-foreground";
export const SMALL = "text-xs text-muted-foreground";
export const STACK = "flex flex-col gap-3";
export const ROW = "flex flex-wrap items-center gap-2";
export const LINK = "font-medium text-primary underline underline-offset-4 hover:no-underline rounded-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";
/** 좁은 폭(768px 미만)에서는 표의 한 줄을 세로로 쌓는다 */
export const T_HEAD = "max-md:hidden", T_BODY = "max-md:block", T_ROW = "max-md:block max-md:px-4 max-md:py-2.5";
export const CELL = "max-md:block max-md:p-0.5 max-md:whitespace-normal max-md:break-words max-md:empty:hidden";
export const Lb = ({ children }: { children: ReactNode }) => <span className="mr-2 text-xs text-muted-foreground md:hidden">{children}</span>;

export function A({ to, children, ...rest }: { to: string; children?: ReactNode } & React.AnchorHTMLAttributes<HTMLAnchorElement>) {
  const { onClick, ...other } = rest;
  return <a href={to} {...other} onClick={(e) => { onClick?.(e); if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); go(to); }}>{children}</a>;
}
export function LinkButton({ to, children, variant = "outline", size = "default", className }: { to: string; children: ReactNode; variant?: "default" | "outline" | "ghost" | "secondary" | "link"; size?: "default" | "sm"; className?: string }) {
  return <A to={to} className={cn(buttonVariants({ variant, size }), className)}>{children}</A>;
}

export function PageHeader({ title, sub, actions }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0"><h1 className={H1}>{title}</h1>{sub && <p className={cn(SUB, "mt-1")}>{sub}</p>}</div>
      {actions && <div className={ROW}>{actions}</div>}
    </div>
  );
}
export function Loading({ children = "불러오는 중…", className }: { children?: ReactNode; className?: string }) {
  return <div role="status" className={cn("flex items-center gap-2 text-sm text-muted-foreground", className)}><Spinner role="presentation" aria-label={undefined} aria-hidden="true" className="text-primary" /><span>{children}</span></div>;
}
const TONE_ICON = { info: Info, warning: TriangleAlert, success: Check, danger: CircleAlert };
/** 안내 상자. 색 + 아이콘 + 글자 */
export function Note({ tone = "info", role = "note", children, action, className }: { tone?: keyof typeof TONE_ICON; role?: string; children: ReactNode; action?: ReactNode; className?: string }) {
  const Icon = TONE_ICON[tone];
  return <Alert variant={tone as any} role={role} className={className}><Icon aria-hidden="true" /><AlertDescription className="block">{children}{action && <span className="ml-2">{action}</span>}</AlertDescription></Alert>;
}
/** 오류: 무엇이 / 왜 / 어떻게 */
export function ErrorNote({ error, className }: { error?: ActError | string | null; className?: string }) {
  if (!error) return null;
  if (typeof error === "string") return <Note tone="danger" role="alert" className={className}>{error}</Note>;
  const why = error.copy && error.message === error.copy.what ? ` ${error.copy.why} ${error.copy.next}` : "";
  return <Note tone="danger" role="alert" className={className}>{error.message}{why}</Note>;
}
export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return <Empty className="border border-dashed"><EmptyHeader><EmptyTitle>{title}</EmptyTitle>{children && <EmptyDescription>{children}</EmptyDescription>}</EmptyHeader>{action && <EmptyContent>{action}</EmptyContent>}</Empty>;
}

export const AGENT_STATUS: Record<string, { label: string; variant: "success" | "muted" | "warning" }> = { live: { label: "게시됨", variant: "success" }, draft: { label: "초안", variant: "muted" }, paused: { label: "멈춤", variant: "warning" } };
export const AgentBadge = ({ status }: { status: string }) => { const s = AGENT_STATUS[status] ?? AGENT_STATUS.draft; return <Badge variant={s.variant}>{s.label}</Badge>; };

/** 실패하면 알림을 띄우는 실행기. 누른 동안은 다시 누르지 못한다 */
export function useBusy() {
  const [busy, setBusy] = useState(false);
  const wrap = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    try { await fn(); if (ok) toast(ok); return true; }
    catch (e) { toast.error(errText(e)); return false; }
    finally { setBusy(false); }
  };
  return [busy, wrap] as const;
}

/** 제목, 본문, 확인 단추가 있는 대화상자. onSubmit이 던지면 열린 채로 오류를 보인다 */
export function FormDialog({ open, onOpenChange, title, description, children, submitLabel = "저장", danger, disabled, onSubmit, wide }: {
  open: boolean; onOpenChange: (o: boolean) => void; title: string; description?: ReactNode; children?: ReactNode; submitLabel?: string; danger?: boolean; disabled?: boolean; onSubmit: () => Promise<unknown>; wide?: boolean;
}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); if (busy || disabled) return;
    setBusy(true); setError(null);
    try { await onSubmit(); onOpenChange(false); } catch (err) { setError(errText(err)); } finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) setError(null); onOpenChange(o); }}>
      <DialogContent className={cn("max-h-[90dvh] overflow-y-auto", wide && "sm:max-w-2xl")}>
        <DialogHeader><DialogTitle>{title}</DialogTitle>{description && <DialogDescription>{description}</DialogDescription>}</DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-4">
          {children}
          <ErrorNote error={error} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>취소</Button>
            <Button type="submit" variant={danger ? ("danger" as any) : "default"} disabled={busy || disabled}>{submitLabel}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return <div className="rounded-xl border bg-card p-4"><div className={SMALL}>{label}</div><div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>{sub && <div className={cn(SMALL, "mt-1")}>{sub}</div>}</div>;
}
/** 용량·한도 막대. 숫자를 글로도 적는다 */
export function Meter({ label, used, limit, unit = "" }: { label: string; used: number; limit: number | null; unit?: string }) {
  const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  return (
    <div>
      <div className="flex justify-between gap-2 text-xs"><span className="text-muted-foreground">{label}</span><span className="tabular-nums">{used.toLocaleString("ko-KR")}{unit} / {limit === null ? "정하지 않음" : `${limit.toLocaleString("ko-KR")}${unit}`}</span></div>
      <div className="mt-1 h-1.5 rounded-full bg-muted" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={limit ?? 0} aria-valuenow={used}><div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

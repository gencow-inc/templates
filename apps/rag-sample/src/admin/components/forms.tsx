/** 설정 화면에서 되풀이되는 칸. 모든 칸은 이름이 있다 */
import { useId, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { cn } from "@/lib/utils";
import { H2, SMALL } from "./ui";
import type { Option } from "../lib/labels";

export function Section({ title, description, actions, children, className }: { title?: ReactNode; description?: ReactNode; actions?: ReactNode; children?: ReactNode; className?: string }) {
  const id = useId();
  return (
    <section aria-labelledby={title ? id : undefined} className={cn("flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4", className)}>
      {(title || actions) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {title && <h2 id={id} className={H2}>{title}</h2>}
          {actions}
        </div>
      )}
      {description && <p className={SMALL}>{description}</p>}
      {children}
    </section>
  );
}

export function SwitchRow({ label, description, checked, onChange, disabled }: { label: ReactNode; description?: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <div id={`${id}-l`} className="text-sm font-medium">{label}</div>
        {description && <p id={`${id}-d`} className={SMALL}>{description}</p>}
      </div>
      <Switch className="mt-0.5" aria-labelledby={`${id}-l`} aria-describedby={description ? `${id}-d` : undefined} checked={checked} onCheckedChange={(v) => onChange(!!v)} disabled={disabled} />
    </div>
  );
}

export function SelectBox({ label, value, options, onChange, className, size = "default", disabled }: { label: string; value: string; options: Option[]; onChange: (v: string) => void; className?: string; size?: "sm" | "default"; disabled?: boolean }) {
  return (
    <Select value={value} onValueChange={(v) => { if (v !== null) onChange(String(v)); }} disabled={disabled}>
      <SelectTrigger aria-label={label} size={size} className={className}><SelectValue>{options.find((o) => o.value === value)?.label ?? value}</SelectValue></SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>{options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
    </Select>
  );
}
export function SelectField({ label, description, ...rest }: { label: string; description?: ReactNode; value: string; options: Option[]; onChange: (v: string) => void; disabled?: boolean }) {
  return (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      <SelectBox label={label} className="w-full" {...rest} />
      {description && <FieldDescription>{description}</FieldDescription>}
    </Field>
  );
}

/** 몇 개 가운데 하나를 고르는 단추 줄 */
export function Segmented({ label, value, options, onChange, className }: { label: string; value: string; options: { value: string; label: ReactNode }[]; onChange: (v: string) => void; className?: string }) {
  return (
    <ToggleGroup aria-label={label} variant="outline" size="sm" spacing={1} value={[value]} onValueChange={(v) => { const next = (v as string[])[0]; if (next) onChange(next); }} className={cn("max-w-full flex-wrap", className)}>
      {options.map((o) => <ToggleGroupItem key={o.value} value={o.value} className="aria-pressed:border-primary aria-pressed:bg-accent aria-pressed:font-semibold">{o.label}</ToggleGroupItem>)}
    </ToggleGroup>
  );
}

export const charCount = (s: string) => [...s].length;
export function Counter({ used, max, id }: { used: number; max: number; id?: string }) {
  const left = max - used;
  return <span id={id} className={cn("text-xs tabular-nums", left < 0 ? "font-semibold text-danger" : "text-muted-foreground")}>{left < 0 ? `${(-left).toLocaleString("ko-KR")}자 넘음` : `${used.toLocaleString("ko-KR")} / ${max.toLocaleString("ko-KR")}자`}</span>;
}
export const FieldProblem = ({ message }: { message?: string | null }) => (message ? <p role="alert" className="text-xs text-danger">{message}</p> : null);

export function Pager({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1 && page <= 1) return null;
  return (
    <nav aria-label="쪽 넘기기" className="mt-3 flex items-center justify-center gap-2">
      <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}><ChevronLeft aria-hidden="true" />이전</Button>
      <span className="text-xs tabular-nums text-muted-foreground">{page} / {pages}쪽</span>
      <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>다음<ChevronRight aria-hidden="true" /></Button>
    </nav>
  );
}

export const copyText = (text: string) =>
  (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(() => { toast("복사했습니다."); }, () => { toast.error("복사하지 못했습니다. 글을 선택해 복사하세요."); });
export function CopyButton({ text, label = "복사", ariaLabel }: { text: string; label?: string; ariaLabel?: string }) {
  return <Button type="button" variant="outline" size="sm" aria-label={ariaLabel} onClick={() => void copyText(text)}><Copy aria-hidden="true" />{label}</Button>;
}

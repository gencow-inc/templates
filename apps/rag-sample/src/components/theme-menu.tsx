import { Monitor, Moon, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { setThemeMode, useTheme, THEME_LABEL, type ThemeMode } from "@/lib/theme";

const THEME_ICON = { system: Monitor, light: Sun, dark: Moon };
export function ThemeMenu({ className }: { className?: string }) {
  const { mode } = useTheme(), Icon = THEME_ICON[mode];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="sm" className={className} aria-label={`테마 바꾸기 (현재: ${THEME_LABEL[mode]})`} />}><Icon aria-hidden="true" />테마</DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-36">
        <DropdownMenuRadioGroup value={mode} onValueChange={(v) => setThemeMode(v as ThemeMode)}>
          {(["light", "dark", "system"] as ThemeMode[]).map((m) => { const I = THEME_ICON[m]; return <DropdownMenuRadioItem key={m} value={m}><I aria-hidden="true" />{THEME_LABEL[m]}</DropdownMenuRadioItem>; })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

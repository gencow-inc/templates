/** 앱 이름 표시 */
import type { ReactNode } from "react";

const Logo = () => <span aria-hidden="true" className="inline-flex h-[13px] w-[18px] flex-none items-center justify-center gap-[2px] rounded-[3px] border-[1.5px] border-foreground"><b className="size-[2px] rounded-full bg-foreground" /><b className="size-[2px] rounded-full bg-foreground" /><b className="size-[2px] rounded-full bg-foreground" /></span>;
export const Brand = ({ name, children }: { name: string; children?: ReactNode }) => <div className="flex min-w-0 items-center gap-2 text-[15px] font-bold tracking-tight"><Logo /><span className="truncate">{name}{children}</span></div>;

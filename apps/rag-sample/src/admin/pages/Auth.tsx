/** 로그인과 가입(`/login`), 관리 화면을 볼 수 없는 사람의 안내 */
import { useState, type FormEvent, type ReactNode } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { ThemeMenu } from "@/components/theme-menu";
import { auth, signOut } from "@/lib/client";
import { APP_LABEL } from "../../../gencow/constants";
import { Brand } from "../components/Brand";
import { H2, SMALL, STACK, ErrorNote } from "../components/ui";
import type { Me } from "../lib/me";

const MIN_PASSWORD = 8; // gencow/auth.ts의 minPasswordLength와 같아야 한다

export function Centered({ children }: { children: ReactNode }) {
  return <div className="relative grid min-h-dvh place-items-center p-4"><div className="absolute top-3 right-3"><ThemeMenu /></div>{children}</div>;
}

export function AuthForm() {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState(""), [password, setPassword] = useState(""), [name, setName] = useState("");
  const [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault(); setErr(null); setBusy(true);
    try {
      if (mode === "signup") await auth.signUp(email, password, name || email.split("@")[0]);
      else await auth.signIn(email, password);
    } catch (e2) {
      const message = (e2 as Error)?.message ?? "";
      if (mode === "signup" && /already exists/i.test(message)) { setMode("signin"); setPassword(""); setErr("이미 가입한 이메일입니다. 그 계정의 비밀번호로 로그인하세요."); }
      else if (/invalid (email|password)/i.test(message)) setErr("이메일이나 비밀번호가 맞지 않습니다.");
      else setErr(message || "실패했습니다. 입력을 확인하세요.");
    } finally { setBusy(false); }
  }
  return (
    <Centered>
      <Card className="w-full max-w-sm gap-4 p-6">
        <form onSubmit={submit}>
          <FieldGroup className="gap-4">
            <h1><Brand name={APP_LABEL}>{mode === "signin" ? " 로그인" : " 가입"}</Brand></h1>
            {mode === "signup" && <Field><FieldLabel htmlFor="auth-name">이름</FieldLabel><Input id="auth-name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" /></Field>}
            <Field><FieldLabel htmlFor="auth-email">이메일</FieldLabel><Input id="auth-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" /></Field>
            <Field><FieldLabel htmlFor="auth-password">비밀번호</FieldLabel><Input id="auth-password" type="password" required minLength={mode === "signup" ? MIN_PASSWORD : 1} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === "signup" ? "new-password" : "current-password"} /></Field>
            <ErrorNote error={err} />
            <Button type="submit" disabled={busy}>{mode === "signin" ? "로그인" : "가입"}</Button>
            <div className="flex flex-wrap justify-between gap-2">
              <Button type="button" variant="link" className="h-auto p-0" onClick={() => { setMode(mode === "signin" ? "signup" : "signin"); setErr(null); }}>{mode === "signin" ? "계정이 없으면 가입" : "이미 계정이 있으면 로그인"}</Button>
              <a href="/" className={buttonVariants({ variant: "link", className: "h-auto p-0" })}>검색 화면으로</a>
            </div>
            {mode === "signup" && <p className={SMALL}>처음 설치했다면 먼저 가입한 사람이 관리자가 됩니다. 그 뒤에 가입한 사람은 일반 사용자이고, 관리자가 역할을 바꿀 수 있습니다.</p>}
          </FieldGroup>
        </form>
      </Card>
    </Centered>
  );
}

export function NoAccess({ me }: { me: Me }) {
  const removed = me.status !== "active";
  return (
    <Centered>
      <Card className="w-full max-w-sm gap-3 p-6">
        <h1 className={H2}>{removed ? "사용이 중지된 계정입니다" : "관리자만 볼 수 있습니다"}</h1>
        <div className={STACK}>
          <p className="text-sm">{removed ? "관리자가 이 계정의 사용을 막았습니다. 관리자에게 문의하세요." : `${me.user.email} 계정은 일반 사용자입니다. 관리자에게 역할을 바꿔 달라고 요청하세요.`}</p>
          {!removed && <a href="/" className={buttonVariants()}>검색 화면으로</a>}
          <Button variant="link" className="h-auto self-start p-0" onClick={() => void signOut()}>로그아웃</Button>
        </div>
      </Card>
    </Centered>
  );
}

/**
 * 랜딩(`/`): 챗봇을 고르고 묻는다. 복사한 앱에서 가장 먼저 고칠 화면이라 한 파일에 둔다.
 * 문구는 아래 COPY, 질문과 답의 모양은 components/chat/, 통신은 api.ts에 있다.
 */
import { useEffect, useMemo, useState } from "react";
import { useStore } from "zustand";
import { LogIn, LogOut, RotateCcw, Settings2 } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Composer } from "@/components/chat/Composer";
import { Messages } from "@/components/chat/Messages";
import { ThemeMenu } from "@/components/theme-menu";
import { signOut } from "@/lib/client";
import { createChatStore, type UiMessage } from "../shared/chat-controller";
import type { Home, HomeAgent } from "../shared/protocol";
import { landingTransport, loadHome, saveAgent, savedAgent } from "./api";
import { SourceSheet, type Picked } from "./SourceSheet";

const COPY = {
  name: "RAG 샘플",
  title: "무엇을 찾아 드릴까요?",
  subtitle: "챗봇을 고르고 질문하면 등록된 자료에서 찾아 답합니다.",
  placeholder: "질문을 입력하세요",
  loginNeeded: "로그인한 사용자만 검색할 수 있습니다.",
  noAgents: "아직 게시된 챗봇이 없습니다. 관리자가 챗봇을 게시하면 여기에서 고를 수 있습니다.",
  footnote: "AI가 쓴 답이라 틀릴 수 있습니다. 중요한 내용은 출처를 확인하세요. 대화는 관리자가 볼 수 있습니다.",
};

export function Landing() {
  const [home, setHome] = useState<Home | null>(null), [failed, setFailed] = useState<string | null>(null), [picked, setPicked] = useState(savedAgent);
  /** 챗봇을 바꿔도 쓰던 질문은 남긴다 */
  const [typed, setTyped] = useState("");
  const load = () => { setFailed(null); loadHome().then(setHome, (e) => setFailed((e as Error).message)); };
  useEffect(load, []);
  useEffect(() => { document.title = home?.orgName || COPY.name; }, [home?.orgName]);

  const agent = home?.agents.find((a) => a.id === picked) ?? home?.agents[0];
  const canAsk = !!home && (!!home.user || home.guestEnabled);
  return (
    <div className="flex min-h-dvh flex-col">
      <Header home={home} />
      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-4">
        {failed && <Notice text={`화면을 불러오지 못했습니다. ${failed}`}><Button variant="outline" onClick={load}>다시 시도</Button></Notice>}
        {home && !canAsk && <Notice text={COPY.loginNeeded}><a href="/login" className={buttonVariants()}>로그인</a></Notice>}
        {home && canAsk && !agent && <Notice text={COPY.noAgents} />}
        {home && canAsk && agent && <Chat key={agent.id} home={home} agent={agent} typed={typed} onPick={(id, draft) => { saveAgent(id); setTyped(draft); setPicked(id); }} />}
      </main>
    </div>
  );
}

function Header({ home }: { home: Home | null }) {
  const user = home?.user;
  return (
    <header className="flex items-center justify-between gap-2 px-4 py-3">
      <a href="/" className="min-w-0 truncate font-bold tracking-tight">{home?.orgName || COPY.name}</a>
      <nav aria-label="계정" className="flex items-center gap-1">
        <ThemeMenu />
        {user?.isAdmin && <a href="/admin" className={buttonVariants({ variant: "ghost", size: "sm" })}><Settings2 aria-hidden="true" />관리</a>}
        {user && <Button variant="ghost" size="sm" title={user.email} onClick={() => void signOut().then(() => window.location.reload())}><LogOut aria-hidden="true" />로그아웃</Button>}
        {home && !user && <a href="/login" className={buttonVariants({ variant: "ghost", size: "sm" })}><LogIn aria-hidden="true" />로그인</a>}
      </nav>
    </header>
  );
}

function Notice({ text, children }: { text: string; children?: React.ReactNode }) {
  return <div className="m-auto flex max-w-md flex-col items-center gap-4 py-16 text-center"><h1 className="text-2xl font-semibold tracking-tight">{COPY.title}</h1><p className="text-muted-foreground">{text}</p>{children}</div>;
}

/** 고른 챗봇과의 대화. 챗봇을 바꾸면 새로 만들어지고, 이어 가던 대화가 있으면 불러온다 */
function Chat({ home, agent, typed, onPick }: { home: Home; agent: HomeAgent; typed: string; onPick: (id: string, draft: string) => void }) {
  const { store, transport } = useMemo(() => { const transport = landingTransport(agent.id, !!home.user); const created = createChatStore(() => transport); created.getState().setDraft(typed); return { store: created, transport }; }, [agent.id, !!home.user]);
  const s = useStore(store);
  const [picked, setPicked] = useState<Picked | null>(null);
  useEffect(() => setPicked(null), [store]);
  const onSource = (m: UiMessage, no: number) => { if (s.conversationId) setPicked({ conversationId: s.conversationId, seq: m.seq, no }); };
  useEffect(() => { void store.getState().load(); return () => store.getState().stop(); }, [store]);
  const started = s.messages.length > 0;

  const ask = (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Select value={agent.id} onValueChange={(id) => { if (id) onPick(id, s.draft); }}>
          <SelectTrigger aria-label="챗봇 고르기" className="max-w-full min-w-40 bg-card"><SelectValue>{agent.name}</SelectValue></SelectTrigger>
          <SelectContent alignItemWithTrigger={false}>{home.agents.map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}</SelectContent>
        </Select>
        {started && <Button variant="ghost" size="sm" onClick={() => s.restart()}><RotateCcw aria-hidden="true" />새 대화</Button>}
      </div>
      <Composer store={store} maxChars={agent.maxMessageChars} placeholder={COPY.placeholder} disabled={s.loading} />
      <p className="text-center text-xs text-muted-foreground">{COPY.footnote}</p>
    </div>
  );
  if (!started) return (
    <div className="my-auto flex flex-col gap-6 py-12">
      <div className="text-center">
        <h1 className="text-3xl font-semibold tracking-tight text-balance">{COPY.title}</h1>
        <p className="mt-2 text-muted-foreground">{COPY.subtitle}</p>
      </div>
      <Messages store={store} feedback onSource={onSource} />
      {ask}
    </div>
  );
  return (
    <>
      <div className="flex-1 py-6"><Messages store={store} feedback onSource={onSource} /></div>
      <div className="sticky bottom-0 bg-background pt-2 pb-4">{ask}</div>
      <SourceSheet transport={transport} picked={picked} onClose={() => setPicked(null)} />
    </>
  );
}

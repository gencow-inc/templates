/** 사용자와 설정: 가입한 사람의 역할과 사용 중지, 앱 설정 */
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CELL, ErrorNote, FormDialog, Lb, Loading, PageHeader, PAGE_NARROW, SMALL, T_BODY, T_HEAD, T_ROW, useBusy } from "../components/ui";
import { SelectBox } from "../components/forms";
import { AppSettings } from "../components/AppSettings";
import { query, setQuery, useAct, useRead } from "../lib/hooks";
import { fmtDate } from "../lib/format";
import type { Me } from "../lib/me";

type Member = { id: string; name: string; email: string; role: string; status: string; createdAt: string };
const ROLES = [{ value: "member", label: "사용자" }, { value: "admin", label: "관리자" }];

export function Team({ me, loc }: { me: Me; loc: string }) {
  return (
    <div className={PAGE_NARROW}>
      <PageHeader title="사용자와 설정" sub="관리자는 모든 에이전트와 대화를 관리합니다. 사용자는 검색 화면에서 질문만 할 수 있습니다." />
      <Tabs value={query(loc).get("tab") === "settings" ? "settings" : "members"} onValueChange={(v) => setQuery({ tab: v === "settings" ? "settings" : null })}>
        <TabsList aria-label="사용자와 설정"><TabsTrigger value="members">사용자</TabsTrigger><TabsTrigger value="settings">설정</TabsTrigger></TabsList>
        <TabsContent value="members" className="pt-2"><Members me={me} /></TabsContent>
        <TabsContent value="settings" className="pt-2"><AppSettings /></TabsContent>
      </Tabs>
    </div>
  );
}

function Members({ me }: { me: Me }) {
  const { data, error } = useRead<{ items: Member[] }>("member_list");
  const act = useAct();
  const [busy, wrap] = useBusy();
  const [removing, setRemoving] = useState<Member | null>(null);
  return (
    <div className="flex flex-col gap-3">
      <ErrorNote error={error} />
      {!data && !error && <Loading />}
      {data && (
        <Table>
          <TableHeader className={T_HEAD}><TableRow><TableHead>이름</TableHead><TableHead>이메일</TableHead><TableHead>가입</TableHead><TableHead>역할</TableHead><TableHead><span className="sr-only">할 일</span></TableHead></TableRow></TableHeader>
          <TableBody className={T_BODY}>
            {data.items.map((m) => (
              <TableRow key={m.id} className={T_ROW}>
                <TableCell className={CELL}>{m.name}{m.id === me.user.id && <span className="text-muted-foreground"> (나)</span>}</TableCell>
                <TableCell className={CELL}><Lb>이메일</Lb>{m.email}</TableCell>
                <TableCell className={CELL}><Lb>가입</Lb>{fmtDate(m.createdAt)}</TableCell>
                <TableCell className={CELL}><Lb>역할</Lb>{m.status === "active"
                  ? <SelectBox label={`${m.email}의 역할`} size="sm" className="w-28" value={m.role} options={ROLES} disabled={busy} onChange={(v) => { if (v !== m.role) void wrap(() => act("member_set_role", { userId: m.id, role: v }), "역할을 바꿨습니다."); }} />
                  : <Badge variant="muted">사용 중지</Badge>}</TableCell>
                <TableCell className={`${CELL} text-right`}>{m.status === "active"
                  ? <Button variant={"danger" as any} size="sm" disabled={busy} onClick={() => setRemoving(m)}>사용 중지</Button>
                  : <Button variant="outline" size="sm" disabled={busy} onClick={() => void wrap(() => act("member_restore", { userId: m.id }), "사용자로 되돌렸습니다.")}>되돌리기</Button>}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <p className={SMALL}>누구나 로그인 화면에서 가입할 수 있고 처음에는 사용자입니다. 마지막 관리자는 사용자로 바꾸거나 중지할 수 없습니다.</p>
      <FormDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)} title="사용을 중지할까요?" submitLabel="사용 중지" danger
        description={removing ? `${removing.email} 계정은 다음 요청부터 질문할 수 없습니다. 지난 대화는 남고, 언제든 되돌릴 수 있습니다.` : ""}
        onSubmit={() => act("member_remove", { userId: removing!.id })} />
    </div>
  );
}

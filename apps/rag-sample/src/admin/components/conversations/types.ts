/** conversation_list와 conversation_get이 돌려주는 모양 */
export type ConversationItem = {
  id: number; title: string; channel: string; state: ConversationState; startedAt: string; lastMessageAt: string; preview: string; match: string | null;
  who: Who;
  badges: { noBasis: boolean; down: boolean; noCitation: boolean; error: boolean };
};
export type ConversationList = { items: ConversationItem[]; total: number; page: number; pageSize: number; quick: { all: number; noBasis: number; down: number }; range: { from: string; to: string }; q: string | null };

/** 물은 사람. 게스트는 브라우저마다 매긴 번호로 구분한다 */
export type Who = { kind: "guest"; no: number | null } | { kind: "user"; id: string; name: string; email: string };
export const whoText = (w: Who) => (w.kind === "guest" ? `게스트 ${w.no ?? ""}`.trim() : w.name || w.email || "삭제된 사용자");

export type ConversationState = "ongoing" | "ended";
export const STATE_LABEL: Record<ConversationState, string> = { ongoing: "이어지는 중", ended: "끝남" };
export type ThreadMessage = {
  id: number; seq: number; role: string; content: string; state: string | null; noCitation: boolean; truncated: boolean; feedback: "up" | "down" | null; retrieved: number | null; errorCode: string | null; at: string;
  evidence: { no: number; title: string; cited: boolean; url: string | null; excerpt: string | null }[];
  revisedSourceId: number | null; linkedQa: { sourceId: number; title: string }[];
};
export type ConversationDetail = {
  id: number; title: string; channel: string; state: ConversationState; endReason: string | null; who: Who; startedAt: string; lastMessageAt: string;
  messageCount: number; hasIp: boolean; blocked: { visitor: boolean; user: boolean; ip: boolean }; modelTiers: string[]; tokens: { input: number; output: number };
  messages: ThreadMessage[];
};

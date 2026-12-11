/** 액션이 돌려주는 모양 가운데 여러 화면이 함께 쓰는 것(gencow/actions의 handler가 돌려주는 값) */
import type { AgentConfig } from "../../../gencow/lib/config";

export type AgentInfo = {
  id: number; name: string; groupName: string | null; publicId: string; status: "draft" | "live" | "paused";
  draftConfig: AgentConfig; draftRev: number; publishedConfig: AgentConfig | null; publishedAt: string | null; changes: string[];
  learning: { status: string; label: string };
  stats: { chars: number; chunks: number; sources: number; byType: Record<string, number> };
  createdAt: string; lastConversationAt: string | null;
  limits: { maxMessageChars: number; agentDaily: number | null; appDaily: number | null; agentToday: number };
  aiPausedReason: string | null;
};

export type SourceType = "file" | "text" | "qa" | "web";
export type SourceStatus = "queued" | "processing" | "review" | "ready" | "partial" | "failed";
export type SourceItem = {
  id: number; type: SourceType; title: string; status: SourceStatus; enabled: boolean; charCount: number; error: string | null; errorText: string | null;
  lastSyncedAt: string | null; updatedAt: string | null; detail: { filename?: string; sizeBytes?: number; questions?: number; pages?: number; truncatedAt?: number; removedParts?: number }; usingOldContent: boolean;
};
export type SourceList = {
  items: SourceItem[]; total: number; page: number; pageSize: number; counts: Record<SourceType, number>; charTotal: number; sourceCount: number;
  limits: { chars: number; sources: number }; learning: { status: string; label: string }; busy: boolean;
};
export type SourceDetail = {
  id: number; type: SourceType; title: string; status: SourceStatus; enabled: boolean; error: string | null; errorText: string | null; truncatedAt?: number; removedParts?: number; createdAt: string | null; updatedAt: string | null;
  documents: { id: number; title: string; url: string | null; content: string; charCount: number; status: string; errorCode: string | null }[];
  edit: { body?: string; questions?: string[]; answer?: string } | null;
};
export type SourceExport = { filename: string; mime: string; content: string };

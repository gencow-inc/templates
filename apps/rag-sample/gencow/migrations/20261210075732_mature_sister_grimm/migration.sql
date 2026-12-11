CREATE TABLE "account" (
	"id" text PRIMARY KEY,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp,
	"refresh_token_expires_at" timestamp,
	"scope" text,
	"password" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rate_limit" (
	"id" text PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"key" text NOT NULL UNIQUE,
	"count" integer NOT NULL,
	"last_request" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY,
	"expires_at" timestamp NOT NULL,
	"token" text NOT NULL UNIQUE,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY,
	"name" text NOT NULL,
	"email" text NOT NULL UNIQUE,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_guardrails" (
	"agent_id" integer PRIMARY KEY,
	"ip_limit" integer DEFAULT 20 NOT NULL,
	"ip_window_sec" integer DEFAULT 240 NOT NULL,
	"daily_answer_limit" integer,
	"max_message_chars" integer DEFAULT 2000 NOT NULL,
	"limit_message" text DEFAULT '' NOT NULL,
	"rate_message" text DEFAULT '' NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_guardrails" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "agents" (
	"id" serial PRIMARY KEY,
	"public_id" text NOT NULL UNIQUE,
	"name" text NOT NULL,
	"group_name" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"draft_config" jsonb NOT NULL,
	"published_config" jsonb,
	"published_at" timestamp,
	"published_by" text,
	"draft_rev" integer DEFAULT 1 NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"deleted_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "agents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "audit_events" (
	"id" serial PRIMARY KEY,
	"actor_type" text NOT NULL,
	"actor_id" text,
	"actor_label" text DEFAULT '' NOT NULL,
	"agent_id" integer,
	"type" text NOT NULL,
	"target_id" text,
	"detail" jsonb DEFAULT '{}' NOT NULL,
	"at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "audit_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "blocks" (
	"id" serial PRIMARY KEY,
	"agent_id" integer NOT NULL,
	"kind" text NOT NULL,
	"value" text NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "blocks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "chunks" (
	"id" serial PRIMARY KEY,
	"document_id" integer NOT NULL,
	"agent_id" integer NOT NULL,
	"ordinal" integer NOT NULL,
	"section_ref" jsonb NOT NULL,
	"text" text NOT NULL,
	"tsv" tsvector NOT NULL,
	"embedding" vector(1536) NOT NULL
);
--> statement-breakpoint
ALTER TABLE "chunks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "conversations" (
	"id" serial PRIMARY KEY,
	"agent_id" integer NOT NULL,
	"visitor_id" integer,
	"user_id" text,
	"channel" text NOT NULL,
	"state" text DEFAULT 'ongoing' NOT NULL,
	"ended_at" timestamp,
	"end_reason" text,
	"title" text DEFAULT '' NOT NULL,
	"last_seq" integer DEFAULT 0 NOT NULL,
	"ip_hash" text,
	"busy_until" timestamp,
	"started_at" timestamp DEFAULT now() NOT NULL,
	"last_message_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "conversations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "documents" (
	"id" serial PRIMARY KEY,
	"source_id" integer NOT NULL,
	"agent_id" integer NOT NULL,
	"title" text NOT NULL,
	"url" text,
	"storage_key" text,
	"mime_type" text,
	"content" text,
	"content_hash" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"qa_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"fetch_state" text,
	"char_count" integer DEFAULT 0 NOT NULL,
	"fetch_meta" jsonb,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error_code" text,
	"convert_token" text,
	"convert_started_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "documents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ingest_jobs" (
	"id" serial PRIMARY KEY,
	"agent_id" integer NOT NULL,
	"source_id" integer,
	"kind" text NOT NULL,
	"dedupe" text NOT NULL,
	"args" jsonb DEFAULT '{}' NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"cursor" jsonb DEFAULT '{}' NOT NULL,
	"counts" jsonb DEFAULT '{}' NOT NULL,
	"lease_owner" text,
	"lease_expires_at" timestamp,
	"runs" integer DEFAULT 0 NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"next_run_at" timestamp DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"finished_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "ingest_jobs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "messages" (
	"id" serial PRIMARY KEY,
	"conversation_id" integer NOT NULL,
	"agent_id" integer NOT NULL,
	"role" text NOT NULL,
	"seq" integer NOT NULL,
	"content" text DEFAULT '' NOT NULL,
	"state" text,
	"evidence" jsonb,
	"no_citation" boolean DEFAULT false NOT NULL,
	"truncated" boolean DEFAULT false NOT NULL,
	"continuations" integer DEFAULT 0 NOT NULL,
	"continued_turn_key" text,
	"retrieved" integer,
	"feedback" text,
	"model_tier" text,
	"input_tokens" integer,
	"output_tokens" integer,
	"revised_source_id" integer,
	"turn_key" text,
	"error_code" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "messages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "rate_counters" (
	"key" text PRIMARY KEY,
	"window_start" timestamp NOT NULL,
	"count" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"id" integer PRIMARY KEY,
	"org_name" text DEFAULT '' NOT NULL,
	"guest_enabled" boolean DEFAULT true NOT NULL,
	"daily_answer_limit" integer,
	"retention_days" integer,
	"ai_paused_reason" text,
	"maintenance_daily_at" timestamp,
	"agent_char_limit" integer,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "sources" (
	"id" serial PRIMARY KEY,
	"agent_id" integer NOT NULL,
	"type" text NOT NULL,
	"title" text NOT NULL,
	"config" jsonb DEFAULT '{}' NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"char_count" integer DEFAULT 0 NOT NULL,
	"error" text,
	"last_synced_at" timestamp,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sources" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "usage_daily" (
	"id" serial PRIMARY KEY,
	"agent_id" integer NOT NULL,
	"date" text NOT NULL,
	"answers" integer DEFAULT 0 NOT NULL,
	"no_basis" integer DEFAULT 0 NOT NULL,
	"limited" integer DEFAULT 0 NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "usage_daily" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "visitors" (
	"id" serial PRIMARY KEY,
	"token_version" integer DEFAULT 1 NOT NULL,
	"first_seen_at" timestamp DEFAULT now() NOT NULL,
	"last_seen_at" timestamp DEFAULT now() NOT NULL,
	"busy_until" timestamp,
	"busy_turn_key" text
);
--> statement-breakpoint
ALTER TABLE "visitors" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "account_user_id_idx" ON "account" ("user_id");--> statement-breakpoint
CREATE INDEX "session_user_id_idx" ON "session" ("user_id");--> statement-breakpoint
CREATE INDEX "verification_identifier_idx" ON "verification" ("identifier");--> statement-breakpoint
CREATE INDEX "audit_events_at" ON "audit_events" ("at");--> statement-breakpoint
CREATE UNIQUE INDEX "blocks_uniq" ON "blocks" ("agent_id","kind","value");--> statement-breakpoint
CREATE UNIQUE INDEX "chunks_doc_ordinal" ON "chunks" ("document_id","ordinal");--> statement-breakpoint
CREATE INDEX "chunks_agent" ON "chunks" ("agent_id");--> statement-breakpoint
CREATE INDEX "chunks_tsv_gin" ON "chunks" USING gin ("tsv");--> statement-breakpoint
CREATE INDEX "chunks_embedding_hnsw" ON "chunks" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "conversations_agent" ON "conversations" ("agent_id","last_message_at");--> statement-breakpoint
CREATE INDEX "conversations_visitor" ON "conversations" ("visitor_id","last_message_at");--> statement-breakpoint
CREATE INDEX "conversations_user" ON "conversations" ("user_id","last_message_at");--> statement-breakpoint
CREATE INDEX "documents_source" ON "documents" ("source_id");--> statement-breakpoint
CREATE INDEX "documents_agent" ON "documents" ("agent_id","enabled");--> statement-breakpoint
CREATE INDEX "documents_qa_keys" ON "documents" USING gin ("qa_keys");--> statement-breakpoint
CREATE UNIQUE INDEX "ingest_jobs_open" ON "ingest_jobs" ("dedupe") WHERE state in ('queued','running');--> statement-breakpoint
CREATE INDEX "ingest_jobs_due" ON "ingest_jobs" ("state","next_run_at");--> statement-breakpoint
CREATE UNIQUE INDEX "messages_conv_seq" ON "messages" ("conversation_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "messages_conv_turn" ON "messages" ("conversation_id","turn_key") WHERE role = 'visitor' and turn_key is not null;--> statement-breakpoint
CREATE INDEX "messages_agent_created" ON "messages" ("agent_id","created_at");--> statement-breakpoint
CREATE INDEX "rate_counters_window" ON "rate_counters" ("window_start");--> statement-breakpoint
CREATE INDEX "sources_agent" ON "sources" ("agent_id","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "usage_daily_uniq" ON "usage_daily" ("agent_id","date");--> statement-breakpoint
CREATE INDEX "visitors_seen" ON "visitors" ("last_seen_at");--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent_guardrails" ADD CONSTRAINT "agent_guardrails_agent_id_agents_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "blocks" ADD CONSTRAINT "blocks_agent_id_agents_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chunks" ADD CONSTRAINT "chunks_document_id_documents_id_fkey" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "chunks" ADD CONSTRAINT "chunks_agent_id_agents_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_agent_id_agents_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_visitor_id_visitors_id_fkey" FOREIGN KEY ("visitor_id") REFERENCES "visitors"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_source_id_sources_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_agent_id_agents_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ingest_jobs" ADD CONSTRAINT "ingest_jobs_agent_id_agents_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_id_conversations_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_agent_id_agents_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sources" ADD CONSTRAINT "sources_agent_id_agents_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE CASCADE;--> statement-breakpoint
CREATE POLICY "rls_agent_guardrails_select_0" ON "agent_guardrails" AS PERMISSIVE FOR SELECT TO public USING ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_agent_guardrails_insert_0" ON "agent_guardrails" AS PERMISSIVE FOR INSERT TO public WITH CHECK ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_agent_guardrails_update_0" ON "agent_guardrails" AS PERMISSIVE FOR UPDATE TO public USING ((select rag_is_admin())) WITH CHECK ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_agent_guardrails_delete_0" ON "agent_guardrails" AS PERMISSIVE FOR DELETE TO public USING ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_agents_select_0" ON "agents" AS PERMISSIVE FOR SELECT TO public USING ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_agents_insert_0" ON "agents" AS PERMISSIVE FOR INSERT TO public WITH CHECK ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_agents_update_0" ON "agents" AS PERMISSIVE FOR UPDATE TO public USING ((select rag_is_admin())) WITH CHECK ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_agents_delete_0" ON "agents" AS PERMISSIVE FOR DELETE TO public USING ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_audit_events_select_0" ON "audit_events" AS PERMISSIVE FOR SELECT TO public USING ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_audit_events_insert_0" ON "audit_events" AS PERMISSIVE FOR INSERT TO public WITH CHECK (nullif(current_setting('app.user_id', true), '') is not null);--> statement-breakpoint
CREATE POLICY "rls_blocks_select_0" ON "blocks" AS PERMISSIVE FOR SELECT TO public USING ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_blocks_insert_0" ON "blocks" AS PERMISSIVE FOR INSERT TO public WITH CHECK ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_blocks_update_0" ON "blocks" AS PERMISSIVE FOR UPDATE TO public USING ((select rag_is_admin())) WITH CHECK ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_blocks_delete_0" ON "blocks" AS PERMISSIVE FOR DELETE TO public USING ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_chunks_select_0" ON "chunks" AS PERMISSIVE FOR SELECT TO public USING ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_chunks_insert_0" ON "chunks" AS PERMISSIVE FOR INSERT TO public WITH CHECK ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_chunks_update_0" ON "chunks" AS PERMISSIVE FOR UPDATE TO public USING ((select rag_is_admin())) WITH CHECK ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_chunks_delete_0" ON "chunks" AS PERMISSIVE FOR DELETE TO public USING ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_conversations_select_0" ON "conversations" AS PERMISSIVE FOR SELECT TO public USING ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_conversations_insert_0" ON "conversations" AS PERMISSIVE FOR INSERT TO public WITH CHECK ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_conversations_update_0" ON "conversations" AS PERMISSIVE FOR UPDATE TO public USING ((select rag_is_admin())) WITH CHECK ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_conversations_delete_0" ON "conversations" AS PERMISSIVE FOR DELETE TO public USING ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_documents_select_0" ON "documents" AS PERMISSIVE FOR SELECT TO public USING ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_documents_insert_0" ON "documents" AS PERMISSIVE FOR INSERT TO public WITH CHECK ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_documents_update_0" ON "documents" AS PERMISSIVE FOR UPDATE TO public USING ((select rag_is_admin())) WITH CHECK ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_documents_delete_0" ON "documents" AS PERMISSIVE FOR DELETE TO public USING ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_ingest_jobs_select_0" ON "ingest_jobs" AS PERMISSIVE FOR SELECT TO public USING ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_ingest_jobs_insert_0" ON "ingest_jobs" AS PERMISSIVE FOR INSERT TO public WITH CHECK ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_ingest_jobs_update_0" ON "ingest_jobs" AS PERMISSIVE FOR UPDATE TO public USING ((select rag_is_admin())) WITH CHECK ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_ingest_jobs_delete_0" ON "ingest_jobs" AS PERMISSIVE FOR DELETE TO public USING ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_messages_select_0" ON "messages" AS PERMISSIVE FOR SELECT TO public USING ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_messages_insert_0" ON "messages" AS PERMISSIVE FOR INSERT TO public WITH CHECK ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_messages_update_0" ON "messages" AS PERMISSIVE FOR UPDATE TO public USING ((select rag_is_admin())) WITH CHECK ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_messages_delete_0" ON "messages" AS PERMISSIVE FOR DELETE TO public USING ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_settings_select_0" ON "settings" AS PERMISSIVE FOR SELECT TO public USING ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_settings_insert_0" ON "settings" AS PERMISSIVE FOR INSERT TO public WITH CHECK ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_settings_update_0" ON "settings" AS PERMISSIVE FOR UPDATE TO public USING ((select rag_is_admin())) WITH CHECK ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_settings_delete_0" ON "settings" AS PERMISSIVE FOR DELETE TO public USING ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_sources_select_0" ON "sources" AS PERMISSIVE FOR SELECT TO public USING ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_sources_insert_0" ON "sources" AS PERMISSIVE FOR INSERT TO public WITH CHECK ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_sources_update_0" ON "sources" AS PERMISSIVE FOR UPDATE TO public USING ((select rag_is_admin())) WITH CHECK ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_sources_delete_0" ON "sources" AS PERMISSIVE FOR DELETE TO public USING ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_usage_daily_select_0" ON "usage_daily" AS PERMISSIVE FOR SELECT TO public USING ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_usage_daily_insert_0" ON "usage_daily" AS PERMISSIVE FOR INSERT TO public WITH CHECK ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_usage_daily_update_0" ON "usage_daily" AS PERMISSIVE FOR UPDATE TO public USING ((select rag_is_admin())) WITH CHECK ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_usage_daily_delete_0" ON "usage_daily" AS PERMISSIVE FOR DELETE TO public USING ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_visitors_select_0" ON "visitors" AS PERMISSIVE FOR SELECT TO public USING ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_visitors_insert_0" ON "visitors" AS PERMISSIVE FOR INSERT TO public WITH CHECK ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_visitors_update_0" ON "visitors" AS PERMISSIVE FOR UPDATE TO public USING ((select rag_is_admin())) WITH CHECK ((select rag_is_admin()));--> statement-breakpoint
CREATE POLICY "rls_visitors_delete_0" ON "visitors" AS PERMISSIVE FOR DELETE TO public USING ((select rag_is_admin()));
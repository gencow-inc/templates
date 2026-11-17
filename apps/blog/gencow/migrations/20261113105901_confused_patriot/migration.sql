CREATE TABLE "api_tokens" (
	"id" serial PRIMARY KEY,
	"name" text NOT NULL,
	"token_hash" text NOT NULL UNIQUE,
	"prefix" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"last_used_at" timestamp,
	"revoked_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;
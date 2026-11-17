/**
 * gencow/schema.ts — 블로그 스키마 (docs/blog/architecture.md 5장)
 *
 * posts에는 RLS를 걸지 않는다. 공개 조회는 procedure에서 status='published'로 제한하고,
 * 쓰기는 procedure에서 운영자(owner)를 확인한다.
 */
import { defineRelations } from "drizzle-orm";
import { jsonb, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";
import { account, authRelationsConfig, rateLimit, session, user, verification } from "./schema-auth";

export const posts = pgTable("posts", {
  id: serial("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  title: text("title").default("").notNull(),
  body: text("body").default("").notNull(),
  summary: text("summary"),
  tags: jsonb("tags").$type<string[]>().default([]).notNull(),
  status: text("status").default("draft").notNull(),
  publishedAt: timestamp("published_at"),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

/** MCP 등 외부 연동용 API 토큰. 평문은 저장하지 않고 SHA-256 해시만 저장한다. */
export const apiTokens = pgTable("api_tokens", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  prefix: text("prefix").notNull(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  lastUsedAt: timestamp("last_used_at"),
  revokedAt: timestamp("revoked_at"),
});

/** OAuth 동적 클라이언트 등록(RFC 7591). 공개 클라이언트(PKCE)만 지원한다. */
export const oauthClients = pgTable("oauth_clients", {
  id: serial("id").primaryKey(),
  clientId: text("client_id").notNull().unique(),
  name: text("name").notNull(),
  redirectUris: jsonb("redirect_uris").$type<string[]>().default([]).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

/** 인가 코드. 평문은 저장하지 않고 해시만 저장한다. 5분 유효, 1회용. */
export const oauthCodes = pgTable("oauth_codes", {
  id: serial("id").primaryKey(),
  codeHash: text("code_hash").notNull().unique(),
  clientId: text("client_id").notNull(),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at").notNull(),
  usedAt: timestamp("used_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const relations = defineRelations({
  user,
  session,
  account,
  verification,
  rateLimit,
  posts,
  apiTokens,
  oauthClients,
  oauthCodes,
}, (r) => ({
  ...authRelationsConfig(r),
}));

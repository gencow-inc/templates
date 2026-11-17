/**
 * gencow/index.ts — 진입점. procedure를 defineApi로 등록한다.
 */
import "./runtime";

import { defineApi } from "@gencow/core";
import { suggest } from "./assist";
import { upload as imageUpload } from "./images";
import { mcp, mcpGet } from "./mcp";
import { approve as oauthApprove, asMeta1, asMeta2, client as oauthClient, register as oauthRegister, resMeta, token as oauthToken } from "./oauth";
import { create as tokenCreate, list as tokenList, revoke as tokenRevoke } from "./tokens";
import {
  adminGet,
  adminList,
  create,
  getBySlug,
  listPublished,
  me,
  publish,
  remove,
  save,
  unpublish,
} from "./posts";

export default defineApi({
  procedures: {
    listPublished,
    getBySlug,
    me,
    adminList,
    adminGet,
    create,
    save,
    publish,
    unpublish,
    remove,
    suggest,
    imageUpload,
    tokenCreate,
    tokenList,
    tokenRevoke,
    oauthClient,
    oauthApprove,
  },
  httpRoutes: { mcp, mcpGet, asMeta1, asMeta2, resMeta, oauthRegister, oauthToken },
});

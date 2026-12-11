/**
 * Typed procedure / workflow builders — bind once with `GencowSchema` from `./generated/db-schema.gen`.
 * Import `procedure`, `httpRoute`, `workflow` from here, not from `@gencow/core`.
 * Regenerate `generated/db-schema.gen.ts` with `gencow codegen` when `gencow.config` schema paths change.
 */
import type { GencowSchema } from "./generated/db-schema.gen";
import { createGencowHttpRouteBuilders, createGencowProcedureBuilders, createGencowWorkflowBuilders } from "@gencow/core";

export const procedure = createGencowProcedureBuilders<GencowSchema>();
export const httpRoute = createGencowHttpRouteBuilders<GencowSchema>();
export const workflow = createGencowWorkflowBuilders<GencowSchema>();

export type Me = {
  user: { id: string; name: string; email: string };
  role: "admin" | "member" | null;
  status: "active" | "removed" | null;
  setupNeeded: boolean;
  orgName: string;
  appLimitSet: boolean;
  aiPausedReason: string | null;
  features: { secret: boolean; web: boolean };
};

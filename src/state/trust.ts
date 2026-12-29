export type WorkspaceTrustState = {
  choice: "restricted" | "trusted" | "blocked";
  environment: string;
  environment_path: string | null;
  applied: boolean;
};

export function trustState(value: unknown): WorkspaceTrustState | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const choice = record.choice;
  if (choice !== "restricted" && choice !== "trusted" && choice !== "blocked") return null;
  return {
    choice,
    environment: typeof record.environment === "string" ? record.environment : "none",
    environment_path: typeof record.environment_path === "string" ? record.environment_path : null,
    applied: record.applied === true,
  };
}

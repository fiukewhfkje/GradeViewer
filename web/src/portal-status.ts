import type { PortalStatus } from "./api";

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

export function validPortalStatus(status: unknown): status is PortalStatus {
  return (
    isRecord(status) &&
    typeof status.connected === "boolean" &&
    typeof status.needsReconnect === "boolean" &&
    Array.isArray(status.selected) &&
    status.selected.every((id) => typeof id === "string" && !!id)
  );
}

export function portalDisconnected(status?: PortalStatus) {
  return (
    validPortalStatus(status) && !status.connected && !status.needsReconnect
  );
}

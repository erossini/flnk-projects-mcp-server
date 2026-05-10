// FastLinkIt Projects REST API client used by the MCP server's tool handlers.
// Thin wrapper around fetch — auth via X-Api-Key, JSON in/out, structured errors
// rethrown so the MCP layer can surface them to the calling client clearly.

const DEFAULT_BASE_URL = "https://flnk.it";

export interface FlnkitConfig {
  apiKey: string;
  baseUrl: string;
  agentId: string;
  /** Skip TLS verification (local-dev self-signed certs). Off by default. */
  insecure: boolean;
}

export class FlnkitApiError extends Error {
  constructor(public status: number, public statusText: string, public body: string) {
    super(`FastLinkIt API ${status} ${statusText}: ${body || "(empty body)"}`);
    this.name = "FlnkitApiError";
  }
}

export function loadConfig(): FlnkitConfig {
  const apiKey = process.env.FLNKIT_API_KEY;
  if (!apiKey) {
    throw new Error(
      "FLNKIT_API_KEY env var is required. Generate an API key with the 'projects' scope at <host>/Account/Manage/ApiKeys.",
    );
  }
  const baseUrl = (process.env.FLNKIT_API_BASE || DEFAULT_BASE_URL).replace(/\/$/, "");
  const agentId = process.env.FLNKIT_AGENT_ID || "claude-code";
  const insecure =
    process.env.FLNKIT_INSECURE === "1" || baseUrl.includes("localhost");
  return { apiKey, baseUrl, agentId, insecure };
}

async function request<T>(
  cfg: FlnkitConfig,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  // Local-dev TLS bypass — applied once per process, before the first fetch.
  // Node's built-in fetch (undici) honours NODE_TLS_REJECT_UNAUTHORIZED at
  // request time, so flipping it here disables verification for subsequent
  // calls. Don't undo it after — the calling MCP client expects a stable
  // process. Production base URLs never trip this branch.
  if (cfg.insecure && !(globalThis as any).__flnkit_insecure_installed) {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    (globalThis as any).__flnkit_insecure_installed = true;
  }

  const url = `${cfg.baseUrl}${path}`;
  const init: RequestInit = {
    method,
    headers: {
      "X-Api-Key": cfg.apiKey,
      Accept: "application/json",
      ...(body !== undefined ? { "Content-Type": "application/json; charset=utf-8" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  };

  const res = await fetch(url, init);
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new FlnkitApiError(res.status, res.statusText, text);
  }

  // 204 No Content guard — none of the current endpoints return that, but
  // future ones might.
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

// ===== Endpoint shapes (kept loose — the server is the source of truth) =====

export interface ProjectListItem {
  id: string;
  name: string;
  methodology: "Kanban" | "Agile" | "Waterfall" | string;
  status: string;
  prefix: string | null;
  color: string | null;
  organizationId: string | null;
  itemCount: number;
  updatedAt: string;
}

export interface ProjectContext {
  id: string;
  name: string;
  methodology: string;
  description: string | null;
  prefix: string | null;
  color: string | null;
  organizationId: string | null;
  allowedTypes: { key: string; label: string; icon: string }[];
  columns: { key: string; label: string; isDoneState: boolean; color: string | null }[];
  recentItems: { id: string; number: number; title: string; type: string; status: string }[];
}

export interface PlannedWorkItem {
  local_id: number;
  title: string;
  type: string;
  description?: string;
  acceptance_criteria?: string;
  repro_steps?: string;
  initial_status?: string;
  priority?: string;
  parent_local_id?: number | null;
  estimate_optimistic_hours?: number;
  estimate_likely_hours?: number;
  estimate_pessimistic_hours?: number;
  depends_on_local_ids?: number[];
  tags?: string[];
}

export interface SubmitPlanResponse {
  createdCount: number;
  created: {
    localId: number;
    id: string;
    number: number;
    title: string;
    type: string;
    status: string;
    parentId: string | null;
  }[];
  errors: { localId: number; message: string }[];
}

export interface AgentRunResponse {
  runId: number;
  workItemId: string;
  previousStatus: string;
  newStatus: string;
  startedAt: string;
}

export interface AttachmentResponse {
  id: number;
  fileName: string;
  contentType: string;
  fileSize: number;
  uploadedAt: string;
  uploadedBy: string;
  downloadUrl: string;
}

// ===== Public API =====

export const api = {
  listProjects: (cfg: FlnkitConfig) =>
    request<ProjectListItem[]>(cfg, "GET", "/api/projects"),

  getContext: (cfg: FlnkitConfig, projectId: string, assignee?: string) => {
    // Append ?assignee=... when set so Scan mode gets a server-side filtered
    // recentItems list (and a higher cap) instead of paging client-side.
    const qs = assignee
      ? `?assignee=${encodeURIComponent(assignee)}&recentItems=200`
      : "";
    return request<ProjectContext>(cfg, "GET", `/api/projects/${projectId}/context${qs}`);
  },

  submitPlan: (cfg: FlnkitConfig, projectId: string, items: PlannedWorkItem[], summary?: string) =>
    request<SubmitPlanResponse>(cfg, "POST", `/api/projects/${projectId}/plan`, { summary, items }),

  startRun: (cfg: FlnkitConfig, projectId: string, workItemId: string, summary?: string) =>
    request<AgentRunResponse>(
      cfg,
      "POST",
      `/api/projects/${projectId}/work-items/${workItemId}/agent-run/start`,
      { agentId: cfg.agentId, summary },
    ),

  completeRun: (
    cfg: FlnkitConfig,
    projectId: string,
    workItemId: string,
    runId: number,
    narrative?: string,
    skipReview?: boolean,
  ) =>
    request<AgentRunResponse>(
      cfg,
      "POST",
      `/api/projects/${projectId}/work-items/${workItemId}/agent-run/${runId}/complete`,
      { narrative, skipReview: !!skipReview },
    ),

  blockRun: (
    cfg: FlnkitConfig,
    projectId: string,
    workItemId: string,
    runId: number,
    reason: string,
    narrative?: string,
  ) =>
    request<AgentRunResponse>(
      cfg,
      "POST",
      `/api/projects/${projectId}/work-items/${workItemId}/agent-run/${runId}/block`,
      { reason, narrative },
    ),

  attachToWorkItem: async (
    cfg: FlnkitConfig,
    workItemId: string,
    filePath: string,
  ): Promise<AttachmentResponse> => {
    // Multipart upload — fetch + FormData handles boundary + content-type for
    // us. Don't go through request() because that path always sets
    // Content-Type: application/json which would clash with the multipart
    // type FormData injects via the Blob's MIME.
    const fs = await import("node:fs/promises");
    const path = await import("node:path");
    const stat = await fs.stat(filePath).catch((err) => {
      throw new Error(`Attachment file not found: ${filePath} (${err.message})`);
    });
    if (!stat.isFile()) {
      throw new Error(`Attachment path is not a regular file: ${filePath}`);
    }

    // Same TLS bypass logic as the JSON path — applied once per process.
    if (cfg.insecure && !(globalThis as any).__flnkit_insecure_installed) {
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
      (globalThis as any).__flnkit_insecure_installed = true;
    }

    const fileBytes = await fs.readFile(filePath);
    const fileName = path.basename(filePath);
    // Browser-style File constructor — Node 20+ has it built in. Lets the
    // server's FormFile handler see a proper filename + content-type.
    const file = new File([fileBytes], fileName, {
      type: guessContentType(fileName),
    });

    const form = new FormData();
    form.append("file", file);

    const url = `${cfg.baseUrl}/api/projects/work-items/${workItemId}/attachments`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "X-Api-Key": cfg.apiKey,
        Accept: "application/json",
        // No explicit Content-Type — fetch + FormData sets multipart/form-data
        // with the right boundary. Setting it manually breaks the boundary.
      },
      body: form,
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new FlnkitApiError(res.status, res.statusText, text);
    }
    return (await res.json()) as AttachmentResponse;
  },
};

/**
 * Best-effort content-type detection from filename extension. Matches the
 * common screenshot / document / archive extensions a Bug-mode attachment
 * would carry. Falls back to application/octet-stream so the server still
 * accepts the upload — the server-side allowlist is by extension, not type.
 */
function guessContentType(fileName: string): string {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  const map: Record<string, string> = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    svg: "image/svg+xml",
    pdf: "application/pdf",
    txt: "text/plain",
    log: "text/plain",
    json: "application/json",
    xml: "application/xml",
    md: "text/markdown",
    zip: "application/zip",
    mp4: "video/mp4",
    webm: "video/webm",
    mov: "video/quicktime",
  };
  return map[ext] ?? "application/octet-stream";
}

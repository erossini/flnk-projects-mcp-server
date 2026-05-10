// MCP tool definitions for the FastLinkIt Projects API. Each tool is a thin
// wrapper around an `api.*` call: input schema validated by MCP, output is
// returned to the calling client as a JSON-serialised content block.

import type { FlnkitConfig, PlannedWorkItem } from "./api.js";
import { api } from "./api.js";

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (cfg: FlnkitConfig, args: Record<string, any>) => Promise<unknown>;
}

export const TOOLS: ToolDef[] = [
  {
    name: "list_projects",
    description:
      "List the projects the authenticated user owns. Returns id / name / methodology / item count for each. Use this first to find the project the user is asking about.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    handler: (cfg) => api.listProjects(cfg),
  },

  {
    name: "get_project_context",
    description:
      "Fetch one project's planning context: methodology, allowed work-item types (e.g. epic / story / task / bug), Kanban column vocabulary (use these keys for initial_status), and the most recent existing items so a planner can avoid duplicates and parent new work into existing epics. Pass `assignee` to filter recentItems to work assigned to that user / agent id (used for Scan mode — 'what's assigned to me?').",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "Project Guid from list_projects." },
        assignee: {
          type: "string",
          description: "Optional. When set, filter recentItems to items where AssigneeUserId matches this value. Pass the agent identifier (e.g. 'claude-code') to find work assigned to this client; the response cap automatically lifts to 200 so the full assigned list comes back.",
        },
      },
      required: ["projectId"],
      additionalProperties: false,
    },
    handler: (cfg, args) => api.getContext(cfg, args.projectId, args.assignee),
  },

  {
    name: "submit_plan",
    description:
      "Materialise a plan into real work items on the board. Items survive hierarchy (parent_local_id) and FinishToStart dependencies (depends_on_local_ids). The server validates types against the project's methodology; per-item failures come back in the errors array. ALWAYS get explicit human confirmation before calling this.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        summary: { type: "string", description: "Optional one-line description of the plan." },
        items: {
          type: "array",
          minItems: 1,
          maxItems: 200,
          items: {
            type: "object",
            properties: {
              local_id: { type: "integer", description: "Within-this-plan integer id used to reference this item from parent_local_id / depends_on_local_ids." },
              title: { type: "string" },
              type: { type: "string", description: "Must match one of the keys returned in get_project_context.allowedTypes." },
              description: { type: "string" },
              acceptance_criteria: { type: "string", description: "Required for stories — bullet list of testable conditions." },
              repro_steps: { type: "string", description: "Required for bugs — numbered list with expected vs actual." },
              initial_status: { type: "string", description: "Must match a column key from get_project_context.columns." },
              priority: { type: "string", enum: ["lowest", "low", "normal", "high", "highest"] },
              parent_local_id: { type: ["integer", "null"] },
              estimate_optimistic_hours: { type: "number" },
              estimate_likely_hours: { type: "number" },
              estimate_pessimistic_hours: { type: "number" },
              depends_on_local_ids: { type: "array", items: { type: "integer" } },
              tags: { type: "array", items: { type: "string" } },
            },
            required: ["local_id", "title", "type"],
            additionalProperties: false,
          },
        },
      },
      required: ["projectId", "items"],
      additionalProperties: false,
    },
    handler: (cfg, args) => api.submitPlan(cfg, args.projectId, args.items as PlannedWorkItem[], args.summary),
  },

  {
    name: "start_task",
    description:
      "Open an agent run on a work item: opens a tracking row server-side and moves the item to the project's in-progress column. Returns runId — store it; you'll need it for complete_task / block_task. Use when the user says 'I'll start working on FLNKA-N' or similar.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        workItemId: { type: "string", description: "Work item Guid from list_projects → get_project_context.recentItems." },
        summary: { type: "string", description: "Optional short description of what you're about to do." },
      },
      required: ["projectId", "workItemId"],
      additionalProperties: false,
    },
    handler: (cfg, args) => api.startRun(cfg, args.projectId, args.workItemId, args.summary),
  },

  {
    name: "complete_task",
    description:
      "Close an agent run successfully: stamps the run with a narrative summarising what changed and moves the item to the project's review (or done) column. Set skipReview=true to land directly in done — use only when the user explicitly approves skipping review.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        workItemId: { type: "string" },
        runId: { type: "integer", description: "From start_task response." },
        narrative: { type: "string", description: "Markdown summary of what was done — surfaced in the work-item preview pane." },
        skipReview: { type: "boolean", description: "When true, lands the item in Done instead of Review." },
      },
      required: ["projectId", "workItemId", "runId"],
      additionalProperties: false,
    },
    handler: (cfg, args) =>
      api.completeRun(cfg, args.projectId, args.workItemId, args.runId, args.narrative, args.skipReview),
  },

  {
    name: "block_task",
    description:
      "Close an agent run as Blocked: records the reason and moves the item to the project's blocked column (when one exists). Use when you can't finish the task — needs human intervention, missing context, external dependency, etc. The reason is mandatory.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        workItemId: { type: "string" },
        runId: { type: "integer" },
        reason: { type: "string", description: "Short description of the blocker — surfaced to the human. Required." },
        narrative: { type: "string", description: "Optional longer narrative of what you tried before hitting the blocker." },
      },
      required: ["projectId", "workItemId", "runId", "reason"],
      additionalProperties: false,
    },
    handler: (cfg, args) =>
      api.blockRun(cfg, args.projectId, args.workItemId, args.runId, args.reason, args.narrative),
  },

  {
    name: "attach_to_work_item",
    description:
      "Upload a file as a work-item attachment (screenshots of bugs, repro recordings, log dumps, etc.). Used after submit_plan / start_task to attach evidence — pass the absolute path to a local file and it lands on the work item's Attachments section, viewable + downloadable like any other attachment. Allowlisted by extension on the server (executables rejected). Max 25 MB.",
    inputSchema: {
      type: "object",
      properties: {
        workItemId: { type: "string", description: "Work item Guid to attach the file to." },
        filePath: { type: "string", description: "Absolute path to the local file. Must be readable from the MCP server's process." },
      },
      required: ["workItemId", "filePath"],
      additionalProperties: false,
    },
    handler: (cfg, args) =>
      api.attachToWorkItem(cfg, args.workItemId, args.filePath),
  },
];

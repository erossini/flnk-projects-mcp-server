#!/usr/bin/env node
// FastLinkIt Projects MCP server entry point. Boots a stdio MCP server that
// exposes six tools (list_projects / get_project_context / submit_plan /
// start_task / complete_task / block_task) any MCP-aware client can call —
// Claude Desktop, Cursor, etc. The server is stateless: it loads config from
// env at startup and proxies tool invocations to the FastLinkIt REST API.

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

import { FlnkitApiError, loadConfig } from "./api.js";
import { TOOLS } from "./tools.js";

async function main(): Promise<void> {
  const cfg = loadConfig();

  const server = new Server(
    { name: "flnkit-projects", version: "0.1.0" },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOLS.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: args } = req.params;
    const tool = TOOLS.find((t) => t.name === name);
    if (!tool) {
      return {
        isError: true,
        content: [{ type: "text", text: `Unknown tool: ${name}` }],
      };
    }

    try {
      const result = await tool.handler(cfg, (args ?? {}) as Record<string, any>);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    } catch (err) {
      // FlnkitApiError carries the HTTP status + body — surface verbatim so
      // the calling client sees exactly what the server complained about.
      // Other errors (network, JSON parse, etc.) get a plain message.
      const text =
        err instanceof FlnkitApiError
          ? `${err.message}`
          : err instanceof Error
            ? err.message
            : String(err);
      return {
        isError: true,
        content: [{ type: "text", text }],
      };
    }
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);

  // The server runs until stdin closes (which Claude Desktop / Cursor use to
  // signal shutdown). No explicit loop needed — the SDK handles it.
}

main().catch((err) => {
  // Fatal config problem (missing API key, bad URL) — print to stderr so the
  // host client surfaces it, then exit non-zero so Claude Desktop's status
  // panel shows the server as failed.
  console.error(`flnkit-mcp-server: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});

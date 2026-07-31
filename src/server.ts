import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

/**
 * Builds the MCP server instance.
 *
 * Phase 1: empty surface (no tools / resources / prompts yet).
 * Phase 2+: register investigate_order, confirm_and_resolve,
 *           four orderops:// resources, and investigate_order_ops prompt.
 */
export function createOrderOpsServer(): McpServer {
  const server = new McpServer({
    name: "order-ops-investigator",
    version: "1.0.0",
  });

  // Domain tools, resources, and prompts land in later phases.
  return server;
}

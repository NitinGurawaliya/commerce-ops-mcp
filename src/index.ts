import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { prisma } from "./db/client.js";
import {
  handleMcpDelete,
  handleMcpGet,
  handleMcpPost,
} from "./transport/http.js";

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? "127.0.0.1";

const app = createMcpExpressApp({ host: HOST });

app.get("/health", async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.status(200).json({
      ok: true,
      service: "order-ops-investigator",
      transport: "streamable-http",
      mcpPath: "/mcp",
    });
  } catch (error) {
    console.error("Health check DB error:", error);
    res.status(503).json({
      ok: false,
      error: "database_unavailable",
    });
  }
});

app.post("/mcp", (req, res) => {
  void handleMcpPost(req, res);
});

app.get("/mcp", (req, res) => {
  void handleMcpGet(req, res);
});

app.delete("/mcp", (req, res) => {
  void handleMcpDelete(req, res);
});

app.listen(PORT, HOST, () => {
  console.log(
    `Order Ops MCP listening on http://${HOST}:${PORT} (MCP: /mcp, health: /health)`,
  );
});

async function shutdown(signal: string) {
  console.log(`Received ${signal}, shutting down...`);
  await prisma.$disconnect();
  process.exit(0);
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});

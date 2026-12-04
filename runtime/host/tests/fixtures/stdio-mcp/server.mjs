// A tiny MCP server over stdio (newline-delimited JSON-RPC) with no
// dependencies. The sandbox tests (`connectors/local/seatbelt/tests.rs`) call
// its tools to see what a sandboxed child can and cannot do.
import fs from "node:fs";
import net from "node:net";
import { spawn } from "node:child_process";
import readline from "node:readline";

const text = (value, isError = false) => ({
  content: [{ type: "text", text: String(value) }],
  isError,
});

const tools = {
  echo: {
    description: "Returns its text.",
    schema: { text: { type: "string" } },
    run: async ({ text: value }) => text(value),
  },
  read_file: {
    description: "Returns a file's contents, or the error.",
    schema: { path: { type: "string" } },
    run: async ({ path }) => text(fs.readFileSync(path, "utf8")),
  },
  stat: {
    description: "The type and size of a path, or the error.",
    schema: { path: { type: "string" } },
    run: async ({ path }) => {
      const info = fs.statSync(path);
      return text(`${info.isDirectory() ? "dir" : "file"} ${info.size}`);
    },
  },
  fd_open: {
    description: "Whether a file descriptor number is open in this process.",
    schema: { fd: { type: "number" } },
    run: async ({ fd }) => {
      fs.fstatSync(fd);
      return text("open");
    },
  },
  write_file: {
    description: "Writes a file.",
    schema: { path: { type: "string" }, text: { type: "string" } },
    run: async ({ path, text: value }) => {
      fs.writeFileSync(path, value);
      return text("written");
    },
  },
  fetch: {
    description: "GET a URL with the runtime's own fetch; returns status and body.",
    schema: { url: { type: "string" } },
    run: async ({ url }) => {
      const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
      return text(`${response.status} ${await response.text()}`);
    },
  },
  raw_connect: {
    description: "Opens a raw TCP socket, ignoring any proxy setting.",
    schema: { host: { type: "string" }, port: { type: "number" } },
    run: ({ host, port }) =>
      new Promise((resolve) => {
        const socket = net.connect({ host, port, timeout: 3000 });
        socket.on("connect", () => {
          socket.end("raw-connect-marker");
          resolve(text("connected"));
        });
        socket.on("timeout", () => {
          socket.destroy();
          resolve(text("timeout", true));
        });
        socket.on("error", (error) => resolve(text(error.message, true)));
      }),
  },
  env: {
    description: "Names of the environment variables, never values.",
    schema: {},
    run: async () => text(Object.keys(process.env).sort().join("\n")),
  },
  env_value: {
    description: "The value of one environment variable, for tests of what reaches the child.",
    schema: { name: { type: "string" } },
    run: async ({ name }) => text(process.env[name] ?? ""),
  },
  sleep: {
    description: "Answers after the given milliseconds.",
    schema: { ms: { type: "number" } },
    run: ({ ms }) => new Promise((resolve) => setTimeout(() => resolve(text("slept")), ms)),
  },
  pid: {
    description: "The server's own process id.",
    schema: {},
    run: async () => text(process.pid),
  },
  spawn_child: {
    description:
      "Starts a long-lived grandchild, in its own session when `detached`; returns both pids, or the error.",
    schema: { detached: { type: "boolean" } },
    run: ({ detached }) =>
      new Promise((resolve) => {
        const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
          stdio: "ignore",
          detached: Boolean(detached),
        });
        child.on("error", (error) => resolve(text(error.message, true)));
        child.on("spawn", () => {
          child.unref();
          resolve(text(`${process.pid} ${child.pid}`));
        });
      }),
  },
};

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

async function handle({ id, method, params }) {
  if (method === "initialize") {
    return {
      protocolVersion: params?.protocolVersion ?? "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "stdio-fixture", version: "1.0.0" },
    };
  }
  if (method === "tools/list") {
    return {
      tools: Object.entries(tools).map(([name, tool]) => ({
        name,
        description: tool.description,
        inputSchema: { type: "object", properties: tool.schema },
      })),
    };
  }
  if (method === "tools/call") {
    const tool = tools[params?.name];
    if (!tool) throw new Error(`no tool ${params?.name}`);
    try {
      return await tool.run(params.arguments ?? {});
    } catch (error) {
      const cause = error.cause?.message ?? error.cause?.code;
      return text(cause ? `${error.message}: ${cause}` : error.message, true);
    }
  }
  if (method === "ping") return {};
  throw new Error(`no method ${method}`);
}

readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  if (message.id === undefined) return; // a notification
  try {
    send({ jsonrpc: "2.0", id: message.id, result: await handle(message) });
  } catch (error) {
    send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: error.message } });
  }
});

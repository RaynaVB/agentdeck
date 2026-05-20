require('dotenv').config();

const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const { exec } = require('child_process');
const Anthropic = require('@anthropic-ai/sdk');

// ─── Anthropic client ────────────────────────────────────────────────────────

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// ─── Tool definitions ────────────────────────────────────────────────────────

const tools = [
  {
    name: "read_file",
    description: "Read the contents of a text file from the local filesystem. Returns the file contents as a string.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute or relative path to the file." }
      },
      required: ["path"]
    }
  },
  {
    name: "write_file",
    description: "Write or overwrite a file on the local filesystem. Requires user approval before executing.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path to write the file to." },
        contents: { type: "string", description: "The text contents to write." }
      },
      required: ["path", "contents"]
    }
  },
  {
    name: "run_shell",
    description: "Execute a shell command and return its stdout and stderr. Requires user approval. Times out after 10 seconds.",
    input_schema: {
      type: "object",
      properties: {
        command: { type: "string", description: "The shell command to execute." }
      },
      required: ["command"]
    }
  },
  {
    name: "fetch_url",
    description: "Perform an HTTP GET request to a URL and return the response body as text.",
    input_schema: {
      type: "object",
      properties: {
        url: { type: "string", description: "The URL to fetch." }
      },
      required: ["url"]
    }
  }
];

// ─── Persistence ─────────────────────────────────────────────────────────────

function getConversationPath() {
  return path.join(app.getPath('userData'), 'conversation.json');
}

function loadConversation() {
  const p = getConversationPath();
  if (fs.existsSync(p)) {
    try {
      return JSON.parse(fs.readFileSync(p, 'utf-8'));
    } catch {
      return { messages: [], trace: [] };
    }
  }
  return { messages: [], trace: [] };
}

function saveConversation(state) {
  fs.writeFileSync(getConversationPath(), JSON.stringify(state, null, 2), 'utf-8');
}

// ─── In-memory state ─────────────────────────────────────────────────────────

let state = { messages: [], trace: [] };

function logToTrace(entry) {
  const row = { ...entry, timestamp: new Date().toISOString() };
  state.trace.push(row);
  if (mainWindow) {
    mainWindow.webContents.send('trace-entry', row);
  }
  saveConversation(state);
}

// ─── Approval flow ────────────────────────────────────────────────────────────

// pendingApprovals maps approvalId -> { resolve, reject }
const pendingApprovals = new Map();
let approvalCounter = 0;

function requestApproval(toolName, toolInput) {
  return new Promise((resolve, reject) => {
    const id = String(++approvalCounter);
    pendingApprovals.set(id, { resolve, reject });
    if (mainWindow) {
      mainWindow.webContents.send('request-approval', { id, toolName, toolInput });
    }
  });
}

ipcMain.on('approval-response', (event, { id, approved }) => {
  const pending = pendingApprovals.get(id);
  if (pending) {
    pendingApprovals.delete(id);
    pending.resolve(approved);
  }
});

// ─── Tool execution ────────────────────────────────────────────────────────────

async function executeTool(name, input) {
  switch (name) {
    case 'read_file': {
      const contents = await fs.promises.readFile(input.path, 'utf-8');
      return contents;
    }

    case 'write_file': {
      const approved = await requestApproval('write_file', input);
      if (!approved) return { error: "User rejected this tool call" };
      await fs.promises.writeFile(input.path, input.contents, 'utf-8');
      return `File written to ${input.path}`;
    }

    case 'run_shell': {
      const approved = await requestApproval('run_shell', input);
      if (!approved) return { error: "User rejected this tool call" };
      return new Promise((resolve) => {
        exec(input.command, { timeout: 10000 }, (error, stdout, stderr) => {
          resolve({ stdout, stderr, exitCode: error ? error.code : 0 });
        });
      });
    }

    case 'fetch_url': {
      const resp = await fetch(input.url);
      const body = await resp.text();
      return body.slice(0, 8000); // cap response size
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// ─── Agent loop ────────────────────────────────────────────────────────────────

async function runAgentTurn(userMessage) {
  state.messages.push({ role: "user", content: userMessage });
  saveConversation(state);

  const MAX_TURNS = 10;
  let turnCount = 0;

  while (turnCount < MAX_TURNS) {
    turnCount++;

    const response = await client.messages.create({
      model: "claude-sonnet-4-6",
      max_tokens: 4096,
      tools,
      messages: state.messages
    });

    state.messages.push({ role: "assistant", content: response.content });
    saveConversation(state);

    if (response.stop_reason === "end_turn") {
      const textBlock = response.content.find(b => b.type === "text");
      return textBlock ? textBlock.text : "(no text response)";
    }

    if (response.stop_reason === "tool_use") {
      const toolResults = [];

      for (const block of response.content) {
        if (block.type !== "tool_use") continue;

        logToTrace({ tool: block.name, input: block.input, status: "pending", id: block.id });

        let result;
        try {
          result = await executeTool(block.name, block.input);
          logToTrace({ tool: block.name, input: block.input, status: "ok", result, id: block.id });
        } catch (err) {
          result = `Error: ${err.message}`;
          logToTrace({ tool: block.name, input: block.input, status: "error", result, id: block.id });
        }

        toolResults.push({
          type: "tool_result",
          tool_use_id: block.id,
          content: typeof result === "string" ? result : JSON.stringify(result)
        });
      }

      state.messages.push({ role: "user", content: toolResults });
      saveConversation(state);
      continue;
    }

    break;
  }

  return "(agent stopped — max turns reached)";
}

// ─── IPC handlers ─────────────────────────────────────────────────────────────

ipcMain.handle('send-message', async (event, userMessage) => {
  return await runAgentTurn(userMessage);
});

ipcMain.handle('get-trace', async () => {
  return state.trace;
});

ipcMain.handle('clear-conversation', async () => {
  state = { messages: [], trace: [] };
  saveConversation(state);
  return true;
});

// ─── Window ───────────────────────────────────────────────────────────────────

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    title: 'AgentDeck',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js')
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  state = loadConversation();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, Type } from '@google/genai';

interface HalftimeRequestBody {
  homeScore?: number;
  awayScore?: number;
  userLeftFlankRatio?: number;
  userThroughBalls?: number;
  userLobPasses?: number;
  difficulty?: string;
}

interface HalftimeAdvicePayload {
  source: 'gemini' | 'deterministic';
  lineHeight: number;
  buildUp: 'SHORT_PASSING' | 'BALANCED' | 'COUNTER';
  pressTrapSide: -1 | 0 | 1;
  summary: string;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function parseServerCliOptions(argv: string[]): { port: number; host: string } {
  let cliPort: number | null = null;
  let cliHost: string | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if ((arg === '--port' || arg === '-p') && argv[i + 1]) {
      const parsed = Number(argv[++i]);
      if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) {
        cliPort = parsed;
      }
    } else if (arg.startsWith('--port=')) {
      const parsed = Number(arg.slice('--port='.length));
      if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) {
        cliPort = parsed;
      }
    } else if (arg === '--host' && argv[i + 1]) {
      cliHost = argv[++i];
    } else if (arg.startsWith('--host=')) {
      cliHost = arg.slice('--host='.length);
    }
  }

  const isDevLifecycle = process.env.npm_lifecycle_event === 'dev';
  const envPort = Number(process.env.PORT);
  const nginxPort = Number(process.env.NGINX_PORT);
  const defaultAppPort = Number(process.env.DEFAULT_APP_PORT) || 3000;

  // Prefer explicit CLI --port; in dev lifecycle avoid colliding with container NGINX_PORT (e.g. 8080)
  let port: number;
  if (cliPort !== null) {
    port = cliPort;
  } else if (isDevLifecycle) {
    port =
      Number.isInteger(envPort) && envPort > 0 && envPort !== nginxPort
        ? envPort
        : defaultAppPort;
  } else {
    port = Number.isInteger(envPort) && envPort > 0 ? envPort : 3000;
  }

  const host = cliHost && cliHost.trim().length > 0 ? cliHost.trim() : '0.0.0.0';
  return { port, host };
}

const { port: PORT, host: HOST } = parseServerCliOptions(process.argv.slice(2));

function buildDeterministicAdvice(body: HalftimeRequestBody): HalftimeAdvicePayload {
  const homeScore = Number(body.homeScore ?? 0);
  const awayScore = Number(body.awayScore ?? 0);
  const leftRatio = Number(body.userLeftFlankRatio ?? 0.5);
  const throughBalls = Number(body.userThroughBalls ?? 0);

  let lineHeight = awayScore < homeScore ? 78 : awayScore > homeScore ? 42 : 56;
  if (throughBalls >= 4) {
    lineHeight = Math.max(26, lineHeight - 12);
  }
  const buildUp: HalftimeAdvicePayload['buildUp'] =
    awayScore < homeScore ? 'COUNTER' : awayScore > homeScore ? 'SHORT_PASSING' : 'BALANCED';
  const pressTrapSide: -1 | 0 | 1 =
    leftRatio > 0.58 ? -1 : leftRatio < 0.42 ? 1 : 0;

  const trapLabel =
    pressTrapSide === -1 ? 'left touchline trap' : pressTrapSide === 1 ? 'right touchline trap' : 'central compactness';
  const postureLabel =
    buildUp === 'COUNTER'
      ? 'high counter-attacking press'
      : buildUp === 'SHORT_PASSING'
        ? 'controlled short build-up'
        : 'balanced midfield block';

  return {
    source: 'deterministic',
    lineHeight,
    buildUp,
    pressTrapSide,
    summary: `Athletic AI shifts to ${postureLabel} (line ${lineHeight}) with ${trapLabel}.`,
  };
}

const ROOT_SOURCE_ALLOWLIST = [
  '.env.example',
  'index.html',
  'metadata.json',
  'package.json',
  'server.ts',
  'tsconfig.json',
  'vite.config.ts',
] as const;

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.css', '.html', '.json']);

interface ExportedSourceFile {
  path: string;
  content: string;
  size: number;
  sha256: string;
}

function collectProjectSourceFiles(): ExportedSourceFile[] {
  const out: ExportedSourceFile[] = [];

  const pushFile = (relPath: string, absPath: string) => {
    if (!fs.existsSync(absPath)) return;
    const stat = fs.statSync(absPath);
    if (!stat.isFile() || stat.size > 512 * 1024) return;
    const content = fs.readFileSync(absPath, 'utf8');
    const sha256 = crypto.createHash('sha256').update(content, 'utf8').digest('hex');
    out.push({
      path: relPath.replace(/\\/g, '/'),
      content,
      size: Buffer.byteLength(content, 'utf8'),
      sha256,
    });
  };

  for (const rel of ROOT_SOURCE_ALLOWLIST) {
    pushFile(rel, path.resolve(__dirname, rel));
  }

  const walkSrc = (dirAbs: string, dirRel: string) => {
    if (!fs.existsSync(dirAbs)) return;
    const entries = fs.readdirSync(dirAbs, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'assets') {
        continue;
      }
      const nextAbs = path.join(dirAbs, entry.name);
      const nextRel = `${dirRel}/${entry.name}`;
      if (entry.isDirectory()) {
        walkSrc(nextAbs, nextRel);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (SOURCE_EXTENSIONS.has(ext)) {
          pushFile(nextRel, nextAbs);
        }
      }
    }
  };

  walkSrc(path.resolve(__dirname, 'src'), 'src');
  return out;
}

async function startServer() {
  const app = express();
  app.use(express.json());

  app.get('/api/source-files', (_req: Request, res: Response) => {
    try {
      const files = collectProjectSourceFiles();
      res.status(200).json({
        generatedAt: new Date().toISOString(),
        totalFiles: files.length,
        files,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to read workspace source files';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/tactics/halftime', async (req: Request, res: Response) => {
    const body = (req.body || {}) as HalftimeRequestBody;
    const apiKey = process.env.GEMINI_API_KEY?.trim();

    if (!apiKey) {
      res.status(200).json(buildDeterministicAdvice(body));
      return;
    }

    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Analyze 1st-half soccer telemetry for the AWAY AI manager (Athletic AI) facing the user team (Pulse XI) and choose 2nd-half tactical adjustments: ${JSON.stringify(
          {
            homeScore: Number(body.homeScore ?? 0),
            awayScore: Number(body.awayScore ?? 0),
            userLeftFlankRatio: Number(body.userLeftFlankRatio ?? 0.5),
            userThroughBalls: Number(body.userThroughBalls ?? 0),
            userLobPasses: Number(body.userLobPasses ?? 0),
            difficulty: String(body.difficulty ?? 'SEMI_PRO'),
          }
        )}`,
        config: {
          systemInstruction:
            'You are an elite football tactical director adjusting Athletic AI for the 2nd half. Choose lineHeight (integer 25..90), buildUp ("SHORT_PASSING", "BALANCED", or "COUNTER"), pressTrapSide (-1 left touchline trap, 0 balanced, 1 right touchline trap), and a concise 1-sentence tactical summary under 120 characters.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              lineHeight: { type: Type.INTEGER },
              buildUp: { type: Type.STRING },
              pressTrapSide: { type: Type.INTEGER },
              summary: { type: Type.STRING },
            },
            required: ['lineHeight', 'buildUp', 'pressTrapSide', 'summary'],
          },
        },
      });

      const parsed = JSON.parse(response.text || '{}') as Partial<HalftimeAdvicePayload>;
      const rawHeight = Number(parsed.lineHeight);
      const lineHeight = Number.isFinite(rawHeight)
        ? Math.max(25, Math.min(90, Math.round(rawHeight)))
        : 58;
      const buildUp: HalftimeAdvicePayload['buildUp'] =
        parsed.buildUp === 'SHORT_PASSING' || parsed.buildUp === 'COUNTER' || parsed.buildUp === 'BALANCED'
          ? parsed.buildUp
          : 'BALANCED';
      const pressTrapSide: -1 | 0 | 1 =
        parsed.pressTrapSide === -1 ? -1 : parsed.pressTrapSide === 1 ? 1 : 0;
      const summary =
        typeof parsed.summary === 'string' && parsed.summary.trim().length > 0
          ? parsed.summary.trim().slice(0, 140)
          : 'Athletic AI recalibrates shape and pressing triggers for the 2nd half.';

      res.status(200).json({
        source: 'gemini',
        lineHeight,
        buildUp,
        pressTrapSide,
        summary,
      } satisfies HalftimeAdvicePayload);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Halftime tactical director unavailable';
      res.status(502).json({ error: message });
    }
  });

  app.get('/healthz', (_req: Request, res: Response) => {
    res.status(200).json({ ok: true });
  });

  const distDir = path.resolve(__dirname, 'dist');
  const distIndexHtml = path.join(distDir, 'index.html');
  const hasBuiltDist = fs.existsSync(distIndexHtml);
  const isDevLifecycle = process.env.npm_lifecycle_event === 'dev';
  const isStartLifecycle = process.env.npm_lifecycle_event === 'start';
  const useViteDevMiddleware =
    isDevLifecycle ||
    (!isStartLifecycle &&
      process.env.NODE_ENV !== 'production' &&
      !hasBuiltDist);

  const httpServer = http.createServer(app);
  httpServer.on('error', (err) => {
    console.error('Pitch Pulse XI HTTP server error:', err);
    process.exit(1);
  });

  let viteServer: { close: () => Promise<void> } | null = null;
  if (useViteDevMiddleware) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        // Prevent Vite from spawning a standalone WebSocket server on port 24678
        // (which causes EADDRINUSE deaths during pre-warming/restarts).
        ws: false,
        hmr: false,
        watch: null,
      },
      appType: 'spa',
    });
    viteServer = vite;

    // Vite 8's default /@vite/client still opens a WebSocket to port 24678 even with
    // ws: false / hmr: false, causing unhandled WebSocket rejections behind proxies.
    // Serve a clean zero-WebSocket ESM shim exposing Vite's exact runtime exports.
    const NOOP_VITE_CLIENT_ESM = `
const sheetsMap = new Map();
const linkSheetsMap = new Map();
if (typeof document !== "undefined") {
  document.querySelectorAll("style[data-vite-dev-id]").forEach((el) => {
    sheetsMap.set(el.getAttribute("data-vite-dev-id"), el);
  });
  document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id]').forEach((el) => {
    linkSheetsMap.set(el.getAttribute("data-vite-dev-id"), el);
  });
}
let lastInsertedStyle;
export function updateStyle(id, content) {
  if (typeof document === "undefined" || linkSheetsMap.has(id)) return;
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement("style");
    style.setAttribute("type", "text/css");
    style.setAttribute("data-vite-dev-id", id);
    style.textContent = content;
    if (!lastInsertedStyle) {
      document.head.appendChild(style);
      setTimeout(() => { lastInsertedStyle = undefined; }, 0);
    } else {
      lastInsertedStyle.insertAdjacentElement("afterend", style);
    }
    lastInsertedStyle = style;
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
export function removeStyle(id) {
  if (typeof document === "undefined") return;
  if (linkSheetsMap.has(id)) {
    document.querySelectorAll(\`link[rel="stylesheet"][data-vite-dev-id="\${CSS.escape(id)}"]\`).forEach((el) => el.remove());
    linkSheetsMap.delete(id);
  }
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  const data = {};
  return {
    get data() { return data; },
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== "." && url[0] !== "/") return url;
  const pathname = url.replace(/[?#].*$/, "");
  const { search, hash } = new URL(url, "http://vite.dev");
  return \`\${pathname}?\${queryToInject}\${search ? "&" + search.slice(1) : ""}\${hash || ""}\`;
}
export class ErrorOverlay extends (typeof HTMLElement !== "undefined" ? HTMLElement : class {}) {
  close() {}
}
`;
    app.get('/@vite/client', (_req: Request, res: Response) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.status(200).send(NOOP_VITE_CLIENT_ESM);
    });

    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.use((req: Request, res: Response, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        next();
        return;
      }
      if (fs.existsSync(distIndexHtml)) {
        res.sendFile(distIndexHtml);
      } else {
        res.status(404).send('Build not found');
      }
    });
  }

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    const forceExit = setTimeout(() => process.exit(0), 2000);
    forceExit.unref();
    httpServer.close(() => {
      Promise.resolve(viteServer?.close())
        .catch(() => undefined)
        .finally(() => process.exit(0));
    });
    if (signal === 'SIGTERM' && !httpServer.listening) {
      process.exit(0);
    }
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  httpServer.listen(PORT, HOST, () => {
    console.log(`Pitch Pulse XI server listening on http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Pitch Pulse XI server:', err);
  process.exit(1);
});

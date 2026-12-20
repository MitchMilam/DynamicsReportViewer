import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";
import { execSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Builds to ONE self-contained HTML file (JS + CSS inlined), so the whole
// viewer deploys as a single HTML web resource with no relative-path
// dependencies on other web resources.
//
// `npm run dev` extras (never part of the build):
//   * /__samples          lists the .rdl files in SAMPLE_REPORTS_DIR
//   * /__samples/<file>   serves one of them (the viewer runs it with sample data)
//   * /api/data/*         proxied to DATAVERSE_URL with an Azure CLI token, when
//                         DATAVERSE_URL is set, so the page can run real reports
//                         locally as the signed-in `az login` user.

const SAMPLES = process.env.SAMPLE_REPORTS_DIR ?? "c:/work2/westnet/Reports";
const ORG = process.env.DATAVERSE_URL?.replace(/\/+$/, "");

function samples(): Plugin {
  return {
    name: "sample-reports",
    apply: "serve",
    configureServer(server) {
      // ?devsave=1: exports are written here instead of downloaded (for automated checks)
      server.middlewares.use("/__save", (req, res) => {
        const name = new URL(req.url ?? "", "http://x").searchParams.get("name")?.replace(/[\\/:*?"<>|]/g, "_") ?? "export.bin";
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          const dir = process.env.DEVSAVE_DIR ?? join(tmpdir(), "report-viewer-exports");
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, name), Buffer.concat(chunks));
          res.end("ok");
        });
      });
      server.middlewares.use("/__samples", (req, res) => {
        try {
          const name = decodeURIComponent((req.url ?? "/").replace(/^\/+/, "").split("?")[0]);
          if (!name) {
            const files = readdirSync(SAMPLES).filter((f) => f.toLowerCase().endsWith(".rdl"));
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify(files));
            return;
          }
          if (name.includes("..") || name.includes("/") || name.includes("\\")) throw new Error("bad name");
          res.setHeader("Content-Type", "application/xml; charset=utf-8");
          res.end(readFileSync(join(SAMPLES, name)));
        } catch (e) {
          res.statusCode = 404;
          res.end(String(e));
        }
      });
    },
  };
}

let token: { value: string; at: number } | null = null;
function azToken(): string {
  if (process.env.DATAVERSE_TOKEN) return process.env.DATAVERSE_TOKEN.trim();
  if (!token || Date.now() - token.at > 30 * 60_000) {
    const value = execSync(`az account get-access-token --resource ${ORG} --query accessToken -o tsv`, { encoding: "utf8" }).trim();
    token = { value, at: Date.now() };
  }
  return token.value;
}

export default defineConfig({
  plugins: [react(), viteSingleFile(), samples()],
  base: "./",
  server: ORG
    ? {
        proxy: {
          "/api/data": {
            target: ORG,
            changeOrigin: true,
            configure(proxy) {
              proxy.on("proxyReq", (req) => {
                req.setHeader("Authorization", `Bearer ${azToken()}`);
                req.removeHeader("cookie");
              });
            },
          },
        },
      }
    : undefined,
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2020",
    chunkSizeWarningLimit: 4000,
  },
});

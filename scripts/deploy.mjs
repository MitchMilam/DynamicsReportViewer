#!/usr/bin/env node
// Uploads dist/index.html into the report viewer's HTML web resource and
// publishes it. The web resource is created on the first run if it is missing.
//
//   npm run deploy            upload + publish the current dist/index.html
//   npm run release           build, test, then deploy
//
// Auth: an access token from the Azure CLI (`az login` once, as a user with
// System Customizer rights). Set DATAVERSE_TOKEN to supply a token yourself.
//
// Config (env vars override the defaults below):
//   DATAVERSE_URL           https://yourorg.crm.dynamics.com
//   WEBRESOURCE_NAME        new_reportviewer.html   (use your publisher prefix)
//   SOLUTION                unique name of a solution to add a NEW web resource to (optional)
import { execSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ORG = (process.env.DATAVERSE_URL ?? "https://yourorg.crm.dynamics.com").replace(/\/+$/, "");
const NAME = process.env.WEBRESOURCE_NAME ?? "new_reportviewer.html";
const SOLUTION = process.env.SOLUTION;
const API = `${ORG}/api/data/v9.2`;
const here = dirname(fileURLToPath(import.meta.url));
const file = resolve(here, "..", "dist", "index.html");

function fail(msg) {
  console.error(`\n✖ ${msg}`);
  process.exit(1);
}

function getToken() {
  if (process.env.DATAVERSE_TOKEN) return process.env.DATAVERSE_TOKEN.trim();
  try {
    return execSync(`az account get-access-token --resource ${ORG} --query accessToken -o tsv`, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (e) {
    fail(
      "Could not get a Dataverse token from the Azure CLI.\n" +
        "  Install it (winget install Microsoft.AzureCLI) and run `az login`, or set DATAVERSE_TOKEN.\n" +
        `  Details: ${String(e.stderr ?? e.message).trim()}`,
    );
  }
}

async function call(token, method, path, body, extraHeaders = {}) {
  const res = await fetch(`${API}/${path}`, {
    method,
    headers: {
      ...extraHeaders,
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "Content-Type": "application/json; charset=utf-8",
      "OData-MaxVersion": "4.0",
      "OData-Version": "4.0",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) fail(`${method} ${path} failed: ${res.status} ${res.statusText}\n${await res.text()}`);
  if (res.status === 204) return { entityId: res.headers.get("OData-EntityId") };
  return res.json();
}

const html = (() => {
  try {
    statSync(file);
  } catch {
    fail(`${file} not found. Run \`npm run build\` first.`);
  }
  return readFileSync(file);
})();

const token = getToken();
console.log(`Org:          ${ORG}`);
console.log(`Web resource: ${NAME}`);
console.log(`File:         ${file} (${html.length.toLocaleString()} bytes)`);

const found = await call(token, "GET", `webresourceset?$select=webresourceid,name&$filter=name eq '${NAME.replace(/'/g, "''")}'`);
let id = found.value?.[0]?.webresourceid;
if (id) {
  await call(token, "PATCH", `webresourceset(${id})`, { content: html.toString("base64") });
  console.log("✔ Content updated");
} else {
  const created = await call(
    token,
    "POST",
    "webresourceset",
    { name: NAME, displayname: "Report Viewer", webresourcetype: 1, content: html.toString("base64") },
    SOLUTION ? { "MSCRM.SolutionUniqueName": SOLUTION } : {},
  );
  id = /\(([0-9a-f-]{36})\)/i.exec(created.entityId ?? "")?.[1];
  if (!id) fail("Web resource was created but its id was not returned.");
  console.log(`✔ Created web resource${SOLUTION ? ` in solution ${SOLUTION}` : ""}`);
}

await call(token, "POST", "PublishXml", {
  ParameterXml: `<importexportxml><webresources><webresource>{${id}}</webresource></webresources></importexportxml>`,
});
console.log("✔ Published.");
console.log(`  Open a report: ${ORG}/WebResources/${NAME}?id=<reportid>&action=run`);

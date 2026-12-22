#!/usr/bin/env node
// Uploads dist/index.html (the report viewer page) and menu/reportmenu.js
// (the Run Report flyout script) as web resources and publishes them. Missing
// web resources are created on the first run.
//
//   npm run deploy            upload + publish the current dist/index.html
//   npm run release           build, test, then deploy
//
// Auth: an access token from the Azure CLI (`az login` once, as a user with
// System Customizer rights). Set DATAVERSE_TOKEN to supply a token yourself.
//
// Config (env vars override the defaults below):
//   DATAVERSE_URL           required, e.g. https://yourorg.crm.dynamics.com
//   WEBRESOURCE_NAME        m3_reportviewer.html   (the m3 solution's name)
//   MENU_WEBRESOURCE_NAME   m3_reportmenu.js       (the Run Report flyout script)
//   SOLUTION                unique name of a solution to add a NEW web resource to (optional)
import { execSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

if (!process.env.DATAVERSE_URL) {
  console.error('Set DATAVERSE_URL to your org first, e.g.  $env:DATAVERSE_URL = "https://yourorg.crm.dynamics.com"');
  process.exit(1);
}
const ORG = process.env.DATAVERSE_URL.replace(/\/+$/, "");
const NAME = process.env.WEBRESOURCE_NAME ?? "m3_reportviewer.html";
const MENU_NAME = process.env.MENU_WEBRESOURCE_NAME ?? "m3_reportmenu.js";
const SOLUTION = process.env.SOLUTION;
const API = `${ORG}/api/data/v9.2`;
const here = dirname(fileURLToPath(import.meta.url));
const file = resolve(here, "..", "dist", "index.html");
const menuFile = resolve(here, "..", "menu", "reportmenu.js");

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

function read(path, hint) {
  try {
    statSync(path);
  } catch {
    fail(`${path} not found. ${hint}`);
  }
  return readFileSync(path);
}

// The viewer page, and the Run Report flyout script (told the viewer's name).
const targets = [
  { name: NAME, displayname: "Report Viewer", type: 1, path: file, content: read(file, "Run `npm run build` first.") },
  {
    name: MENU_NAME,
    displayname: "Report Viewer - Run Report menu",
    type: 3,
    path: menuFile,
    content: Buffer.from(
      read(menuFile, "").toString("utf8").replace(/var VIEWER = "[^"]*";/, `var VIEWER = ${JSON.stringify(NAME)};`),
      "utf8",
    ),
  },
];

const token = getToken();
console.log(`Org: ${ORG}`);
const ids = [];
for (const t of targets) {
  console.log(`\n${t.name}  <-  ${t.path} (${t.content.length.toLocaleString()} bytes)`);
  const found = await call(token, "GET", `webresourceset?$select=webresourceid,name&$filter=name eq '${t.name.replace(/'/g, "''")}'`);
  let id = found.value?.[0]?.webresourceid;
  if (id) {
    await call(token, "PATCH", `webresourceset(${id})`, { content: t.content.toString("base64") });
    console.log("✔ Content updated");
  } else {
    const created = await call(
      token,
      "POST",
      "webresourceset",
      { name: t.name, displayname: t.displayname, webresourcetype: t.type, content: t.content.toString("base64") },
      SOLUTION ? { "MSCRM.SolutionUniqueName": SOLUTION } : {},
    );
    id = /\(([0-9a-f-]{36})\)/i.exec(created.entityId ?? "")?.[1];
    if (!id) fail("Web resource was created but its id was not returned.");
    console.log(`✔ Created${SOLUTION ? ` in solution ${SOLUTION}` : ""}`);
  }
  ids.push(id);
}

await call(token, "POST", "PublishXml", {
  ParameterXml: `<importexportxml><webresources>${ids.map((id) => `<webresource>{${id}}</webresource>`).join("")}</webresources></importexportxml>`,
});
console.log("\n✔ Published.");
console.log(`  Open a report: ${ORG}/WebResources/${NAME}?id=<reportid>&action=run`);

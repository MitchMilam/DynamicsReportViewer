#!/usr/bin/env node
// Builds the importable Dynamics solution and the separate button package.
//
//   npm run package      (runs `npm run build` first)
//
// out/M3ReportViewer_<version>.zip   unmanaged solution, publisher "Mitch Milam" (prefix m3):
//                                      m3_reportviewer.html  the report viewer page
//                                      m3_reportmenu.js      the Run Report flyout script
// out/RunReportButton_<version>.zip  button-package/: ribbon XML, merge script, install instructions
//
// The solution holds only these two web resources, so importing it changes
// nothing else in the org. The button goes in separately (see button-package/).
//
// The version comes from package.json ("1.2.3" -> solution version 1.2.3.0).
// The web resource ids are fixed so that importing a new version updates the
// same records.
import { readFileSync, mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync, strToU8 } from "fflate";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
const version = `${pkg.version.split("-")[0].split(".").concat(["0", "0", "0"]).slice(0, 3).join(".")}.0`;

const SOLUTION = { uniqueName: "M3ReportViewer", displayName: "Report Viewer", description: "Replacement for the SSRS report viewer: an HTML report viewer page and the script behind its Run Report flyout button." };
const PUBLISHER = { uniqueName: "MitchMilam", displayName: "Mitch Milam", prefix: "m3", optionValuePrefix: 33833 };

const VIEWER = "m3_reportviewer.html";
const MENU = "m3_reportmenu.js";
const webResources = [
  {
    id: "fa80c0d8-4460-4482-8de4-1caee6f1c106",
    name: VIEWER,
    displayName: "Report Viewer",
    description: "Runs and displays SSRS (.rdl) reports; replaces viewer.aspx.",
    type: 1, // HTML
    content: readFileSync(resolve(root, "dist", "index.html")),
  },
  {
    id: "e17f752c-1f49-4a9f-88a3-53de50f6ca38",
    name: MENU,
    displayName: "Report Viewer - Run Report menu",
    description: "Fills the Run Report flyout button and opens the report viewer.",
    type: 3, // JavaScript
    content: strToU8(readFileSync(resolve(root, "menu", "reportmenu.js"), "utf8").replace(/var VIEWER = "[^"]*";/, `var VIEWER = ${JSON.stringify(VIEWER)};`)),
  },
];

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const solutionXml = `<?xml version="1.0" encoding="utf-8"?>
<ImportExportXml version="9.2.0.0" SolutionPackageVersion="9.2" languagecode="1033" generatedBy="CrmLive" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <SolutionManifest>
    <UniqueName>${SOLUTION.uniqueName}</UniqueName>
    <LocalizedNames>
      <LocalizedName description="${esc(SOLUTION.displayName)}" languagecode="1033" />
    </LocalizedNames>
    <Descriptions>
      <Description description="${esc(SOLUTION.description)}" languagecode="1033" />
    </Descriptions>
    <Version>${version}</Version>
    <Managed>0</Managed>
    <Publisher>
      <UniqueName>${PUBLISHER.uniqueName}</UniqueName>
      <LocalizedNames>
        <LocalizedName description="${esc(PUBLISHER.displayName)}" languagecode="1033" />
      </LocalizedNames>
      <Descriptions />
      <EMailAddress xsi:nil="true"></EMailAddress>
      <SupportingWebsiteUrl xsi:nil="true"></SupportingWebsiteUrl>
      <CustomizationPrefix>${PUBLISHER.prefix}</CustomizationPrefix>
      <CustomizationOptionValuePrefix>${PUBLISHER.optionValuePrefix}</CustomizationOptionValuePrefix>
      <Addresses>
        <Address>
          <AddressNumber>1</AddressNumber>
          <AddressTypeCode>1</AddressTypeCode>
        </Address>
        <Address>
          <AddressNumber>2</AddressNumber>
          <AddressTypeCode>1</AddressTypeCode>
        </Address>
      </Addresses>
    </Publisher>
    <RootComponents>
${webResources.map((w) => `      <RootComponent type="61" schemaName="${w.name}" behavior="0" />`).join("\n")}
    </RootComponents>
    <MissingDependencies />
  </SolutionManifest>
</ImportExportXml>
`;

const customizationsXml = `<?xml version="1.0" encoding="utf-8"?>
<ImportExportXml xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" OrganizationVersion="9.2.0.0" OrganizationSchemaType="Standard" CRMServerServiceabilityVersion="9.2.0.0">
  <Entities />
  <Roles />
  <Workflows />
  <FieldSecurityProfiles />
  <Templates />
  <EntityMaps />
  <EntityRelationships />
  <OrganizationSettings />
  <optionsets />
  <CustomControls />
  <EntityDataProviders />
  <WebResources>
${webResources
  .map(
    (w) => `    <WebResource>
      <WebResourceId>{${w.id}}</WebResourceId>
      <Name>${w.name}</Name>
      <DisplayName>${esc(w.displayName)}</DisplayName>
      <Description>${esc(w.description)}</Description>
      <WebResourceType>${w.type}</WebResourceType>
      <IntroducedVersion>1.0.0.0</IntroducedVersion>
      <IsEnabledForMobileClient>0</IsEnabledForMobileClient>
      <IsAvailableForMobileOffline>0</IsAvailableForMobileOffline>
      <IsCustomizable>1</IsCustomizable>
      <CanBeDeleted>1</CanBeDeleted>
      <IsHidden>0</IsHidden>
      <FileName>/WebResources/${w.name}</FileName>
    </WebResource>`,
  )
  .join("\n")}
  </WebResources>
  <Languages>
    <Language>1033</Language>
  </Languages>
</ImportExportXml>
`;

const contentTypes = `<?xml version="1.0" encoding="utf-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/octet-stream" /><Default Extension="html" ContentType="application/octet-stream" /><Default Extension="js" ContentType="application/octet-stream" /></Types>`;

const files = {
  "[Content_Types].xml": strToU8(contentTypes),
  "solution.xml": strToU8(solutionXml),
  "customizations.xml": strToU8(customizationsXml),
};
for (const w of webResources) files[`WebResources/${w.name}`] = w.content;

const out = resolve(root, "out");
mkdirSync(out, { recursive: true });
const fileVersion = version.replace(/\./g, "_");
const solutionZip = resolve(out, `${SOLUTION.uniqueName}_${fileVersion}.zip`);
writeFileSync(solutionZip, zipSync(files, { level: 9 }));

const buttonDir = resolve(root, "button-package");
const buttonFiles = {};
for (const f of readdirSync(buttonDir)) buttonFiles[`RunReportButton/${f}`] = readFileSync(resolve(buttonDir, f));
const buttonZip = resolve(out, `RunReportButton_${fileVersion}.zip`);
writeFileSync(buttonZip, zipSync(buttonFiles, { level: 9 }));

console.log(`✔ ${solutionZip}`);
console.log(`✔ ${buttonZip}`);

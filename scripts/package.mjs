#!/usr/bin/env node
// Builds the two Dynamics solutions (publisher "Mitch Milam", prefix m3).
//
//   npm run package      (runs `npm run build` first)
//
// out/M3ReportViewer_<ver>.zip            the report viewer: two web resources only
//                                           m3_reportviewer.html  the viewer page
//                                           m3_reportmenu.js      the Run Report (new) menu script
// out/M3RunReportButton_<ver>_managed.zip "Run Report (new)" on the Application Ribbon
// out/M3RunReportButton_<ver>.zip         the same, unmanaged (for a dev org)
//
// The viewer solution changes nothing else in the org. The button solution
// holds only an Application Ribbon customization (button-package/
// application-ribbon.xml). Installed MANAGED, it is a layer of its own, like
// Adobe Sign's and signNow's buttons, so it doesn't replace other ribbon
// customizations and uninstalling it removes the button cleanly.
//
// The version comes from package.json ("1.2.3" -> 1.2.3.0). The web resource
// ids are fixed so that importing a new version updates the same records.
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync, strToU8 } from "fflate";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
const version = `${pkg.version.split("-")[0].split(".").concat(["0", "0", "0"]).slice(0, 3).join(".")}.0`;
const fileVersion = version.replace(/\./g, "_");

const PUBLISHER = { uniqueName: "MitchMilam", displayName: "Mitch Milam", prefix: "m3", optionValuePrefix: 33833 };

const VIEWER = "m3_reportviewer.html";
const MENU = "m3_reportmenu.js";

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function solutionXml({ uniqueName, displayName, description, managed, rootComponents }) {
  return `<?xml version="1.0" encoding="utf-8"?>
<ImportExportXml version="9.2.0.0" SolutionPackageVersion="9.2" languagecode="1033" generatedBy="CrmLive" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <SolutionManifest>
    <UniqueName>${uniqueName}</UniqueName>
    <LocalizedNames>
      <LocalizedName description="${esc(displayName)}" languagecode="1033" />
    </LocalizedNames>
    <Descriptions>
      <Description description="${esc(description)}" languagecode="1033" />
    </Descriptions>
    <Version>${version}</Version>
    <Managed>${managed ? 1 : 0}</Managed>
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
${rootComponents.map((r) => `      ${r}`).join("\n")}
    </RootComponents>
    <MissingDependencies />
  </SolutionManifest>
</ImportExportXml>
`;
}

function customizationsXml({ webResources = [], ribbon = "" }) {
  const wr = webResources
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
    .join("\n");
  return `<?xml version="1.0" encoding="utf-8"?>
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
${ribbon ? ribbon.trim().replace(/^/gm, "  ") + "\n" : ""}${wr ? `  <WebResources>\n${wr}\n  </WebResources>\n` : ""}  <Languages>
    <Language>1033</Language>
  </Languages>
</ImportExportXml>
`;
}

const contentTypes = `<?xml version="1.0" encoding="utf-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/octet-stream" /><Default Extension="html" ContentType="application/octet-stream" /><Default Extension="js" ContentType="application/octet-stream" /></Types>`;

const out = resolve(root, "out");
mkdirSync(out, { recursive: true });
function writeZip(name, files) {
  const path = resolve(out, name);
  writeFileSync(path, zipSync({ "[Content_Types].xml": strToU8(contentTypes), ...files }, { level: 9 }));
  console.log(`✔ ${path}`);
}

// ---- 1. Report viewer: the two web resources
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
    description: "Fills the Run Report (new) flyout button and opens the report viewer.",
    type: 3, // JavaScript
    content: strToU8(readFileSync(resolve(root, "menu", "reportmenu.js"), "utf8").replace(/var VIEWER = "[^"]*";/, `var VIEWER = ${JSON.stringify(VIEWER)};`)),
  },
];
const viewerFiles = {
  "solution.xml": strToU8(
    solutionXml({
      uniqueName: "M3ReportViewer",
      displayName: "Report Viewer",
      description: "Replacement for the SSRS report viewer: the report viewer page and the script behind the Run Report (new) button.",
      managed: false,
      rootComponents: webResources.map((w) => `<RootComponent type="61" schemaName="${w.name}" behavior="0" />`),
    }),
  ),
  "customizations.xml": strToU8(customizationsXml({ webResources })),
};
for (const w of webResources) viewerFiles[`WebResources/${w.name}`] = w.content;
writeZip(`M3ReportViewer_${fileVersion}.zip`, viewerFiles);

// ---- 2. Run Report (new) button: Application Ribbon only
const ribbon = readFileSync(resolve(root, "button-package", "application-ribbon.xml"), "utf8").replace(/<!--[\s\S]*?-->\s*/g, "");
for (const managed of [true, false]) {
  writeZip(`M3RunReportButton_${fileVersion}${managed ? "_managed" : ""}.zip`, {
    "solution.xml": strToU8(
      solutionXml({
        uniqueName: "M3RunReportButton",
        displayName: "Run Report (new) button",
        description: "Adds a Run Report (new) button to forms and main grids that opens reports in the M3 Report Viewer. Requires the M3ReportViewer solution.",
        managed,
        // Type 50 = Ribbon Customization; ":RibbonDiffXml" is the Application Ribbon.
        rootComponents: [`<RootComponent type="50" schemaName=":RibbonDiffXml" behavior="0" />`],
      }),
    ),
    "customizations.xml": strToU8(customizationsXml({ ribbon })),
  });
}

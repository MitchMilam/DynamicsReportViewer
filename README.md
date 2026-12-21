# Dynamics Report Viewer

A replacement for the Dynamics 365 SSRS report viewer (`/crmreports/viewer/viewer.aspx`).
It is a React page deployed as **one HTML web resource**. It:

- reads the report's `.rdl` (the `report` table's `bodytext`) through the Dataverse Web API, using the signed-in user's session, so no extra credentials and the user's own security roles apply;
- runs the report's FetchXML datasets with the same prefiltering as Dynamics: selected records (`context=records`) or the report's default filter;
- renders the report with the formatting in the RDL: page size and margins, page header and footer, textboxes with rich runs, tables, matrices, lists, rectangles, lines, embedded and external images, charts, borders, colors, fonts, number and date formats, visibility and toggles, page breaks, and repeating table headers;
- offers the useful parts of the SSRS toolbar: **Save as PDF**, Print, Excel/CSV/HTML export, all pages in one scrolling view with page navigation, zoom (page width, whole page, 50 to 200%), Find, Refresh, a Parameters panel, drillthrough links, bookmarks, and show/hide toggles.

The PDF is a vector PDF built in the browser (jsPDF). Text stays selectable and links stay clickable. When the report runs against one record, exported files are named after it, such as `Quote-<quote name>.pdf`. Otherwise they use the report name.

## Opening a report

The page takes the same query string as `viewer.aspx`:

```
https://<org>.crm.dynamics.com/WebResources/m3_reportviewer.html?id={REPORT-GUID}&action=run&context=records&recordstype=1084&records={RECORD-GUID}&helpID=Quote.rdl
```

| Parameter     | Meaning |
|---------------|---------|
| `id`          | Report id (`reportid`), braces optional |
| `action`      | `run` (`filter` is accepted and treated as `run`) |
| `context`     | `records` to prefilter to `records`; `default` to use the report's default filter |
| `recordstype` | Entity type code (for example `1084` for quote) or a logical name |
| `records`     | One or more record ids, separated by commas or semicolons |
| `helpID`      | The report file name. It is only shown while the report loads |
| `p:<Name>`    | Optional. Presets a report parameter. Repeat it for multi-value parameters |

When the page is opened through `Xrm.Navigation.openWebResource` / `navigateTo`, the same keys can be passed inside the web resource's `data` parameter.

### The "Run Report (new)" button

Dynamics' own Run Report button always opens `viewer.aspx`. [`button-package/`](button-package/README.md) adds a **Run Report (new)** button next to it on every table that has reports. It's a dynamic flyout that lists the table's reports and opens them in this viewer. It goes on the Application Ribbon and ships as its own managed solution, the same way Adobe Sign and signNow add their buttons, so no existing ribbon customization is replaced.

## Development

```powershell
npm install
npm run dev          # http://localhost:5173
npm test
npm run build        # dist/index.html, one self-contained file
```

Outside Dynamics, `npm run dev` lists the `.rdl` files in `SAMPLE_REPORTS_DIR` (default `c:\work2\westnet\Reports`) and runs them with **invented sample data**, marked "SAMPLE DATA" in the toolbar. Open one directly with `?sample=<file>.rdl`.

To run against a real org from the dev server, set `DATAVERSE_URL`. The dev server then proxies `/api/data` with a token from `az account get-access-token` (or `DATAVERSE_TOKEN`). Your `az login` account must be a user in that org.

```powershell
$env:DATAVERSE_URL = "https://westnet.crm.dynamics.com"; npm run dev
```

Then open `http://localhost:5173/?id=<reportid>&context=records&recordstype=1084&records={<quoteid>}`.

## Shipping

The project ships as two separate pieces:

1. **The viewer solution** (`M3ReportViewer`, publisher **Mitch Milam**, prefix `m3`). It contains only two web resources: `m3_reportviewer.html` (the viewer) and `m3_reportmenu.js` (the script behind the button). Importing it adds no buttons and changes nothing else.
2. **The button solution** (`M3RunReportButton`, managed). It contains only the Application Ribbon definition of **Run Report (new)**. Install it after the viewer, or leave it out and open the viewer some other way.

```powershell
npm run package
```

This builds into `out/`: `M3ReportViewer_<version>.zip`, plus `M3RunReportButton_<version>_managed.zip` to install and `M3RunReportButton_<version>.zip`, an unmanaged copy for a dev org. The version comes from `package.json`. Bump it before each release so that imports upgrade the solutions. The web resource ids are fixed, so each new import updates the same records.

The publisher's unique name is `MitchMilam` and its option value prefix is `33833`. If an org already has your publisher under another unique name, change `PUBLISHER` in `scripts/package.mjs` to match it, or the import creates a second publisher.

## Deploying to a dev org

To push the current build straight into an org without importing a solution:

```powershell
az login                 # once, as a user with System Customizer rights
npm run release          # test + build + upload + publish
```

`scripts/deploy.mjs` uploads `dist/index.html` and `menu/reportmenu.js` and publishes them. It creates the web resources if they don't exist. Settings (environment variables):

| Variable           | Default |
|--------------------|---------|
| `DATAVERSE_URL`    | `https://westnet.crm.dynamics.com` |
| `WEBRESOURCE_NAME` | `m3_reportviewer.html` |
| `MENU_WEBRESOURCE_NAME` | `m3_reportmenu.js`, the Run Report (new) menu script |
| `SOLUTION`         | Optional. The unique name of the solution a new web resource is added to, such as `M3ReportViewer` |

## Code map

| Folder        | What it does |
|---------------|--------------|
| `src/rdl`     | Parses RDL 2005 to 2016 into a typed model (Table and List are converted to Tablix) |
| `src/expr`    | VB.NET expression engine: parser, evaluator, aggregates and scopes, .NET format strings |
| `src/data`    | Dataverse access, FetchXML preparation and paging, parameters, dataset execution, sample data |
| `src/render`  | Evaluates the report into a tree, lays it out, paginates it, and renders it with React and SVG charts |
| `src/export`  | PDF, Excel, CSV and HTML exports |
| `src/ui`      | Parameters panel |
| `menu`        | `reportmenu.js`, the script behind the Run Report (new) button (part of the viewer solution) |
| `button-package` | The button's Application Ribbon definition and install notes (the `M3RunReportButton` solution) |
| `scripts`     | `package.mjs` builds the solution and button zips; `deploy.mjs` pushes to a dev org |

## Known limitations

- **Only FetchXML (`MSCRMFETCH`) datasets run.** SQL datasets (on-premises style reports) return no rows and show a warning.
- **Custom code** (`Code.MyFunction(...)`) and custom assemblies are not run. Those expressions show `#Error`.
- `action=filter` (the Advanced Find prefilter editor) is not built yet. The report's default filter is used.
- Charts cover column, bar, line, area, pie and doughnut, including stacked variants. Gauges, maps and other unsupported items are left as empty space (listed under the warnings button).
- Pagination follows the RDL page size and keeps table rows together. Very complex matrices can break differently from SSRS.

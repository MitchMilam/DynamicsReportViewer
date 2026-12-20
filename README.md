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
https://<org>.crm.dynamics.com/WebResources/new_reportviewer.html?id={REPORT-GUID}&action=run&context=records&recordstype=1084&records={RECORD-GUID}&helpID=Quote.rdl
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

### Replacing the built-in "Run Report" links

Dynamics builds `viewer.aspx` URLs itself, so point users at the web resource from a command bar button (or a form or ribbon script) instead:

```js
// Command bar / ribbon action: run a report against the current record.
function openReport(primaryControl, reportId, reportFileName) {
  const form = primaryControl; // pass PrimaryControl from the command
  const id = form.data.entity.getId().replace(/[{}]/g, "");
  const typeName = form.data.entity.getEntityName();
  const data = new URLSearchParams({
    id: reportId,
    action: "run",
    context: "records",
    recordstype: typeName,
    records: `{${id}}`,
    helpID: reportFileName,
  }).toString();
  Xrm.Navigation.openWebResource("new_reportviewer.html", { openInNewWindow: true }, data);
}
```

For a grid button, pass `SelectedControlSelectedItemIds` and join the ids into `records`.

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

## Deploying

```powershell
az login                 # once, as a user with System Customizer rights
npm run release          # test + build + upload + publish
```

`scripts/deploy.mjs` uploads `dist/index.html` to the web resource and publishes it. It creates the web resource if it doesn't exist. Settings (environment variables):

| Variable           | Default |
|--------------------|---------|
| `DATAVERSE_URL`    | `https://westnet.crm.dynamics.com` |
| `WEBRESOURCE_NAME` | `new_reportviewer.html`. Use your publisher's prefix |
| `SOLUTION`         | Optional. The unique name of the solution a new web resource is added to |

## Code map

| Folder        | What it does |
|---------------|--------------|
| `src/rdl`     | Parses RDL 2005 to 2016 into a typed model (Table and List are converted to Tablix) |
| `src/expr`    | VB.NET expression engine: parser, evaluator, aggregates and scopes, .NET format strings |
| `src/data`    | Dataverse access, FetchXML preparation and paging, parameters, dataset execution, sample data |
| `src/render`  | Evaluates the report into a tree, lays it out, paginates it, and renders it with React and SVG charts |
| `src/export`  | PDF, Excel, CSV and HTML exports |
| `src/ui`      | Parameters panel |

## Known limitations

- **Only FetchXML (`MSCRMFETCH`) datasets run.** SQL datasets (on-premises style reports) return no rows and show a warning.
- **Custom code** (`Code.MyFunction(...)`) and custom assemblies are not run. Those expressions show `#Error`.
- `action=filter` (the Advanced Find prefilter editor) is not built yet. The report's default filter is used.
- Charts cover column, bar, line, area, pie and doughnut, including stacked variants. Gauges, maps and other unsupported items are left as empty space (listed under the warnings button).
- Pagination follows the RDL page size and keeps table rows together. Very complex matrices can break differently from SSRS.

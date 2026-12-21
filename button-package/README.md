# Run Report (new) button

Adds a **Run Report (new)** button that opens reports in the new report viewer. Like the built-in Run Report button, it builds its menu when it opens. It lists the reports that are:

- related to the current table (the report's **Related Record Types**), and
- set to show on forms, for the form button, or on lists, for the grid button (the report's **Display In** setting).

Picking a report opens the viewer with the record id, or with the selected ids on a grid. Each user only sees reports they have read access to.

**The built-in Run Report button is left alone.** Both buttons sit side by side, so users can compare them and you can roll ours back at any time.

## How it's built

It follows the same design as Adobe Sign and signNow:

- **One definition on the Application Ribbon.** The `{!EntityLogicalName}` placeholder puts the button on every table's form (Save group) and main grid (Export Data group). No table's own ribbon is touched, so existing buttons (other vendors' or your own) can't be lost.
- **An enable rule decides where it's active.** `ReportViewerMenu.hasReports` runs an async query for each table and turns the button off where the table has no reports for that location. On forms, the button also stays hidden on unsaved new records.
- **It ships as its own managed solution,** `M3RunReportButton`. A managed solution is a separate layer, so importing it adds to the Application Ribbon instead of replacing other customizations there. Uninstalling it removes the button cleanly.

| File | What it is |
|------|------------|
| `application-ribbon.xml` | The ribbon definition. `npm run package` puts it into the `M3RunReportButton` solution |

## Installing

1. Install **`M3ReportViewer_<version>.zip`** first. It holds the viewer page and the `m3_reportmenu.js` script the button calls.
2. Install **`M3RunReportButton_<version>_managed.zip`** (Solutions > Import).
3. Refresh the browser. **Run Report (new)** appears on forms and main grids of tables that have reports.

To remove the button, delete the **Run Report (new) button** solution. To remove everything, also delete **Report Viewer**.

`M3RunReportButton_<version>.zip` is the same solution, unmanaged, for a development org. Don't import an unmanaged copy into an org whose Application Ribbon someone has customized: an unmanaged import replaces that org's unmanaged Application Ribbon customizations.

## Notes

- The menu loads its list with a synchronous call, because the classic ribbon requires one. The enable rule has usually loaded and cached the list already, so opening the menu is normally instant.
- The modern command designer can't fill a menu at run time, so this is a classic ribbon button. It still shows on the modern command bar.
- An unsaved new record has no id, so the form button stays hidden until the record is saved.
- All ids start with `m3.ApplicationRibbon.RunReport`. The script's menu items point at the `...RunReport.Run.Form` and `...RunReport.Run.Grid` commands, so keep those ids as they are.

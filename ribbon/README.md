# Run Report (new) button (Application Ribbon)

Adds a **Run Report (new)** button that opens reports in the new report viewer. Like the built-in Run Report button, it builds its menu when it opens. It lists the reports that are:

- related to the current table (the report's **Related Record Types**), and
- set to show on forms, for the form button, or on lists, for the grid button (the report's **Display In** setting).

Picking a report opens the viewer with the record id, or with the selected ids on a grid. Each user only sees reports they have read access to.

**The built-in Run Report button is left alone.** Both buttons sit side by side, so users can compare them and you can roll ours back at any time.

## How it's built

It follows the same design as Adobe Sign and signNow:

- **One definition on the Application Ribbon.** The `{!EntityLogicalName}` placeholder puts the button on every table's form and main grid, in the last group (Export Data) right after the built-in Run Report. No table's own ribbon is touched, so existing buttons (other vendors' or your own) can't be lost.
- **An enable rule decides where it's active.** `ReportViewerMenu.hasReports` runs an async query for each table and turns the button off where the table has no reports for that location. On forms, the button also stays hidden on unsaved new records.
- **It ships inside the managed `M3ReportViewer` solution,** together with the viewer and its script. A managed solution is a separate layer, so importing it adds to the Application Ribbon instead of replacing other customizations there. Uninstalling the solution removes the button cleanly.

| File | What it is |
|------|------------|
| `application-ribbon.xml` | The ribbon definition. `npm run package` puts it into the `M3ReportViewer` solution |

## Installing

1. Import **`M3ReportViewer_<version>_managed.zip`** (Solutions > Import). It contains the viewer page, the `m3_reportmenu.js` script and this button.
2. Refresh the browser. **Run Report (new)** appears on the forms and main grids of tables that have reports.

To remove everything, delete the **Report Viewer** solution.

`M3ReportViewer_<version>.zip` is the same solution, unmanaged, for a development org. Don't import an unmanaged copy into an org whose Application Ribbon someone has customized. An unmanaged import replaces that org's unmanaged Application Ribbon customizations.

## Notes

- Unified Interface fills the flyout from a menu object (or a Promise of one), not from menu XML, the same way Microsoft's Create PDF flyout does. The menu reuses the report list the enable rule already loaded, so it usually opens instantly.
- The modern command designer can't fill a menu at run time, so this is a classic ribbon button. It still shows on the modern command bar.
- An unsaved new record has no id, so the form button stays hidden until the record is saved.
- All ids start with `m3.ApplicationRibbon.RunReport`. The report items the script builds use the flyout's own command (`...RunReport.Form` / `...RunReport.Grid`), because Unified Interface only runs commands that a control on the bar references. Keep those ids in step with `RUN_COMMAND` in the script.

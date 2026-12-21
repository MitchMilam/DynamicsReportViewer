# Run Report button

A replacement for the built-in **Run Report** button that opens reports in the new report viewer. Like the original, it builds its menu when it opens. It lists the reports that are:

- related to the current table (the report's **Related Record Types**), and
- set to show on forms, for the form button, or on lists, for the grid button (the report's **Display In** setting).

Picking a report opens the viewer with the record id, or with the selected ids on a grid. Each user only sees reports they have read access to.

**Install the Report Viewer solution (`M3ReportViewer`) first.** It provides the viewer page (`m3_reportviewer.html`) and the script this button calls (`m3_reportmenu.js`). This package only adds the button. You choose the tables, and you can test one table at a time.

| File | What it is |
|------|------------|
| `Add-RunReportButton.ps1` | Adds the button to the tables in an exported solution and keeps every existing ribbon customization |
| `run-report-ribbon.xml` | The button's ribbon pieces; the script fills in the table name |

## Why it's merged, not replaced

A table has one ribbon definition (`RibbonDiffXml`), and importing a solution replaces it. If you paste in a ribbon that only has our button, every other custom button on that table disappears, such as other vendors' buttons or your own commands.

`Add-RunReportButton.ps1` starts from the table's ribbon as it is in your org and adds our pieces to it. Everything already there stays. Every piece it adds has an id starting with `rv.` or `ReportViewerMenu.`, so running it again replaces only those pieces, and `-Remove` takes them out cleanly.

## Adding the button

1. In Power Apps, create an unmanaged solution (for example **Report Buttons**) and add the tables you want the button on. When asked, pick **no** subcomponents. The ribbon comes along with the table.
2. **Export** the solution as **unmanaged**.
3. Run the script on the exported zip, in PowerShell:

   ```powershell
   .\Add-RunReportButton.ps1 -Path .\ReportButtons_1_0_0_0.zip
   ```

   It writes `ReportButtons_1_0_0_0_RunReport.zip` next to the original and lists each table with how many existing buttons it kept. To change only some of the tables in the solution, add `-Tables quote,salesorder`.
4. **Import** the new zip, then select **Publish all customizations**.

Export right before you run the script. The export captures the ribbon at that moment, so a button someone adds in between would be lost when you import.

If Windows blocks the script because it was downloaded, run `Unblock-File .\Add-RunReportButton.ps1` once, or start it with `powershell -ExecutionPolicy Bypass -File .\Add-RunReportButton.ps1 ...`.

### Taking it out again

Export the solution again, then run:

```powershell
.\Add-RunReportButton.ps1 -Path .\ReportButtons_1_0_0_0.zip -Remove
```

Import the result and publish. The built-in Run Report button comes back.

## What it adds to each table

- A **Run Report** flyout on the form command bar and on the main grid. The grid one needs at least one row selected.
- Hide actions for the built-in Run Report buttons (`Mscrm.Form.<table>.RunReport` and `Mscrm.HomepageGrid.<table>.RunReport`).
- The commands that call `m3_reportmenu.js`.

## Notes

- **Why a classic ribbon button:** the modern command designer can't fill a menu at run time, because its menus are fixed lists. The built-in Run Report button uses the classic ribbon's dynamic flyout, so this one does too. It still shows on the modern command bar.
- The menu loads its reports with a synchronous call, because the classic ribbon requires one. It's a single small query when the flyout opens.
- An unsaved new record has no id, so the button asks the user to save first.
- If the built-in button still shows on a table after import, hide it in Ribbon Workbench. Its id may differ on that table.
- The same pieces can be built by hand in Ribbon Workbench, which also merges with the existing ribbon. Use the ids and parameters from `run-report-ribbon.xml`. Keep the `ReportViewerMenu.Run.Form` and `ReportViewerMenu.Run.Grid` command ids exactly as they are, because the script's menu items point at them.

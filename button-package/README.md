# Run Report flyout

A replacement for the built-in **Run Report** button. Like the original, it builds its menu when it opens. It lists the reports that are:

- related to the current table (the report's **Related Record Types**), and
- set to show on forms, for the form button, or on lists, for the grid button (the report's **Display In** setting).

Picking a report opens the report viewer with the record id, or with the selected ids on a grid. It uses the same parameters `viewer.aspx` gets. Each user only sees reports they have read access to.

| File | What it is |
|------|------------|
| `quote-ribbon.xml` | Ribbon definition for Quote: form and main grid buttons, with the built-in Run Report buttons hidden |

**Install the Report Viewer solution (`M3ReportViewer`) first.** It provides the page (`m3_reportviewer.html`) and the script this button calls (`m3_reportmenu.js`). This package only adds the button, so you choose the tables it goes on and can test one table at a time.

## Why a classic ribbon button

The modern command designer can't fill a flyout at run time. Its menus are fixed lists. The built-in Run Report button uses the classic ribbon's dynamic flyout (`PopulateDynamically` / `PopulateQueryCommand`), so this does too. The button still shows on the modern command bar.

## Adding it to Quote

### Option A: import the ribbon XML

1. Make an unmanaged solution containing only the **Quote** table, with no columns, forms or other components.
2. Export it, unzip it, and in `customizations.xml` replace the quote entity's `<RibbonDiffXml>…</RibbonDiffXml>` with the contents of `quote-ribbon.xml`.
3. Zip it again, import it, and publish.

### Option B: Ribbon Workbench

Load a solution containing Quote, then:

1. **Commands.** Add four commands, each with a JavaScript action in library `$webresource:m3_reportmenu.js`:

   | Command | Function | Parameters, in order |
   |---|---|---|
   | `rv.quote.RunReport.Populate.Form` | `ReportViewerMenu.populate` | Crm Parameter `CommandProperties`, Crm Parameter `PrimaryEntityTypeName`, String `form` |
   | `rv.quote.RunReport.Populate.Grid` | `ReportViewerMenu.populate` | Crm Parameter `CommandProperties`, Crm Parameter `SelectedEntityTypeName`, String `grid` |
   | `ReportViewerMenu.Run.Form` | `ReportViewerMenu.run` | Crm Parameter `CommandProperties`, Crm Parameter `PrimaryEntityTypeName`, Crm Parameter `PrimaryControl` |
   | `ReportViewerMenu.Run.Grid` | `ReportViewerMenu.run` | Crm Parameter `CommandProperties`, Crm Parameter `SelectedEntityTypeName`, String (empty), Crm Parameter `SelectedControlSelectedItemIds` |

   The last two ids must be exactly as shown, because the script's menu items point at them.
2. **Buttons.** Drop a **Flyout** on the Form command bar and another on the Home grid. On each, set Label to `Run Report`, ModernImage to `Report`, Populate Dynamically to `true`, Populate Only Once to `false`, and Populate Query Command to the matching Populate command. Add a selection count rule (at least 1) to the grid one.
3. **Hide the originals.** Right-click the built-in **Run Report** button on the form and on the grid, and choose **Hide**.
4. Publish.

## Other tables

Copy `quote-ribbon.xml` and replace `quote` in every `Id` and `Location`. The script itself works on any table.

## Notes

- The menu needs a synchronous call to load the reports, because the classic ribbon requires one. It's a single small query when the flyout opens.
- An unsaved new record has no id, so the button asks the user to save first.
- The ribbon XML hides the built-in buttons through `Mscrm.Form.quote.RunReport` and `Mscrm.HomepageGrid.quote.RunReport`. If one of them still shows, hide it in Ribbon Workbench instead.

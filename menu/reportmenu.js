/*
 * Run Report flyout for the Dynamics Report Viewer.
 *
 * Works like the built-in "Run Report" button: the flyout lists the reports
 * that are related to the current table and marked to show on forms (or on
 * lists, for the grid button). Picking one opens the report viewer web
 * resource with the selected record id(s), using viewer.aspx's parameters.
 *
 * Ribbon wiring (see button-package/README.md):
 *   FlyoutAnchor  PopulateDynamically="true"  PopulateQueryCommand -> ReportViewerMenu.populate
 *   menu buttons  Command -> ReportViewerMenu.run
 */
var ReportViewerMenu = (function () {
  "use strict";

  /** Name of the report viewer HTML web resource. Change if you deployed it under another name. */
  var VIEWER = "m3_reportviewer.html";

  // Report visibility codes on the reportvisibility table.
  var VISIBILITY = { form: 2, grid: 3 };

  // The flyout is rebuilt every time it opens; the last list is kept so the
  // clicked button's id can be turned back into a report.
  var lastReports = [];

  function xml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function clientUrl() {
    return Xrm.Utility.getGlobalContext().getClientUrl();
  }

  /**
   * Reports linked to the table (report categories "Related Record Types")
   * and visible on forms or lists ("Display In"). The ribbon's populate
   * command must answer synchronously, so this uses a synchronous request.
   */
  function loadReports(entityName, mode) {
    var fetch =
      '<fetch distinct="true">' +
      '<entity name="report">' +
      '<attribute name="reportid"/><attribute name="name"/><attribute name="filename"/>' +
      '<order attribute="name"/>' +
      '<filter><condition attribute="parentreportid" operator="null"/></filter>' +
      '<link-entity name="reportentity" from="reportid" to="reportid">' +
      '<filter><condition attribute="objecttypecode" operator="eq" value="' + xml(entityName) + '"/></filter>' +
      "</link-entity>" +
      '<link-entity name="reportvisibility" from="reportid" to="reportid">' +
      '<filter><condition attribute="visibilitycode" operator="eq" value="' + (VISIBILITY[mode] || VISIBILITY.form) + '"/></filter>' +
      "</link-entity>" +
      "</entity></fetch>";
    var req = new XMLHttpRequest();
    req.open("GET", clientUrl() + "/api/data/v9.2/reports?fetchXml=" + encodeURIComponent(fetch), false);
    req.setRequestHeader("Accept", "application/json");
    req.setRequestHeader("OData-MaxVersion", "4.0");
    req.setRequestHeader("OData-Version", "4.0");
    req.send();
    if (req.status !== 200) throw new Error("Could not load reports (" + req.status + "): " + req.responseText);
    return JSON.parse(req.responseText).value || [];
  }

  /**
   * PopulateQueryCommand handler.
   * Ribbon parameters: CommandProperties, PrimaryEntityTypeName (form) or SelectedEntityTypeName (grid),
   * StringParameter "form" | "grid".
   */
  function populate(commandProperties, entityName, mode) {
    // Each location has its own run command (form and grid pass different parameters).
    var command = mode === "grid" ? "ReportViewerMenu.Run.Grid" : "ReportViewerMenu.Run.Form";
    var buttons = "";
    try {
      lastReports = loadReports(entityName, mode);
      for (var i = 0; i < lastReports.length; i++) {
        buttons +=
          '<Button Id="ReportViewerMenu.Report.' + i + '" Command="' + command + '" Sequence="' + (i + 1) * 10 + '"' +
          ' LabelText="' + xml(lastReports[i].name) + '" ToolTipTitle="' + xml(lastReports[i].name) + '"/>';
      }
    } catch (e) {
      lastReports = [];
      console.error(e);
    }
    if (!buttons) {
      buttons = '<Button Id="ReportViewerMenu.None" Command="' + command + '" Sequence="10" LabelText="No reports available"/>';
    }
    commandProperties.PopulationXML =
      '<Menu Id="ReportViewerMenu.Menu"><MenuSection Id="ReportViewerMenu.Section" Sequence="10" DisplayMode="Menu16">' +
      '<Controls Id="ReportViewerMenu.Controls">' + buttons + "</Controls></MenuSection></Menu>";
  }

  /**
   * Command of every report button.
   * Form: CommandProperties, PrimaryEntityTypeName, PrimaryControl.
   * Grid: CommandProperties, SelectedEntityTypeName, StringParameter "", SelectedControlSelectedItemIds.
   */
  function run(commandProperties, entityName, primaryControl, selectedIds) {
    var m = /ReportViewerMenu\.Report\.(\d+)$/.exec((commandProperties && commandProperties.SourceControlId) || "");
    var report = m ? lastReports[parseInt(m[1], 10)] : null;
    if (!report) return;

    var ids = [];
    if (selectedIds && selectedIds.length) {
      ids = selectedIds;
    } else if (primaryControl && primaryControl.data && primaryControl.data.entity) {
      var id = primaryControl.data.entity.getId();
      if (id) ids = [id];
    }
    if (!ids.length) {
      Xrm.Navigation.openAlertDialog({ text: "Save the record before running a report on it." });
      return;
    }

    var data = [
      "id=" + encodeURIComponent(report.reportid),
      "action=run",
      "context=records",
      "recordstype=" + encodeURIComponent(entityName),
      "records=" + encodeURIComponent(ids.map(function (g) { return "{" + String(g).replace(/[{}]/g, "") + "}"; }).join(",")),
      "helpID=" + encodeURIComponent(report.filename || report.name),
    ].join("&");

    Xrm.Navigation.openWebResource(VIEWER, { openInNewWindow: true, width: 1100, height: 900 }, data);
  }

  return { populate: populate, run: run };
})();

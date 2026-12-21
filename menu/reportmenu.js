/*
 * "Run Report (new)" flyout for the Dynamics Report Viewer.
 *
 * Works like the built-in "Run Report" button: the flyout lists the reports
 * that are related to the current table and marked to show on forms (or on
 * lists, for the grid button). Picking one opens the report viewer web
 * resource with the selected record id(s), using viewer.aspx's parameters.
 *
 * The button lives on the Application Ribbon (every table), so an enable rule
 * (hasReports) turns it off on tables that have no reports for that location.
 *
 * Ribbon wiring (ribbon/application-ribbon.xml):
 *   enable rule   CustomRule -> ReportViewerMenu.hasReports   (async)
 *   FlyoutAnchor  PopulateQueryCommand -> ReportViewerMenu.populate
 *   menu buttons  Command "m3.ApplicationRibbon.RunReport.Form" / ".Grid" (same as the flyout) -> ReportViewerMenu.run
 */
var ReportViewerMenu = (function () {
  "use strict";

  /** Name of the report viewer HTML web resource. */
  var VIEWER = "m3_reportviewer.html";

  // Report visibility codes on the reportvisibility table.
  var VISIBILITY = { form: 2, grid: 3 };

  // Command ids of the menu items: must match the ribbon definition.
  // (the flyout's own command: Unified Interface only runs commands a control on the bar uses)
  var RUN_COMMAND = { form: "m3.ApplicationRibbon.RunReport.Form", grid: "m3.ApplicationRibbon.RunReport.Grid" };

  // Reports per "table|mode", loaded once per page.
  var cache = {};
  // The flyout is rebuilt every time it opens; the last list is kept so the
  // clicked item's id can be turned back into a report.
  var lastReports = [];

  function xml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function modeOf(mode) {
    return mode === "grid" ? "grid" : "form";
  }

  /**
   * Reports linked to the table (the report's "Related Record Types") and
   * shown on forms or lists (its "Display In"). Users only get reports they
   * can read.
   */
  function reportsUrl(typeCode, mode) {
    var fetch =
      '<fetch distinct="true">' +
      '<entity name="report">' +
      '<attribute name="reportid"/><attribute name="name"/><attribute name="filename"/>' +
      '<order attribute="name"/>' +
      '<filter><condition attribute="parentreportid" operator="null"/></filter>' +
      '<link-entity name="reportentity" from="reportid" to="reportid">' +
      '<filter><condition attribute="objecttypecode" operator="eq" value="' + xml(typeCode) + '"/></filter>' +
      "</link-entity>" +
      '<link-entity name="reportvisibility" from="reportid" to="reportid">' +
      '<filter><condition attribute="visibilitycode" operator="eq" value="' + VISIBILITY[modeOf(mode)] + '"/></filter>' +
      "</link-entity>" +
      "</entity></fetch>";
    return apiUrl() + "reports?fetchXml=" + encodeURIComponent(fetch);
  }

  function apiUrl() {
    return Xrm.Utility.getGlobalContext().getClientUrl() + "/api/data/v9.2/";
  }

  // reportentity.objecttypecode is the table's number (quote = 1084), not its name.
  var typeCodes = {};
  function typeCodeUrl(entityName) {
    return apiUrl() + "EntityDefinitions(LogicalName='" + encodeURIComponent(entityName) + "')?$select=ObjectTypeCode";
  }
  function getJson(url, async, done, fail) {
    var req = new XMLHttpRequest();
    req.open("GET", url, async);
    setHeaders(req);
    function finish() {
      if (req.status !== 200) return fail(new Error("Request failed (" + req.status + "): " + req.responseText));
      done(JSON.parse(req.responseText));
    }
    if (async) {
      req.onload = finish;
      req.onerror = function () { fail(new Error("Request failed")); };
      req.send();
    } else {
      req.send();
      finish();
    }
  }

  function setHeaders(req) {
    req.setRequestHeader("Accept", "application/json");
    req.setRequestHeader("OData-MaxVersion", "4.0");
    req.setRequestHeader("OData-Version", "4.0");
  }

  /** Async load (used by the enable rule); fills the cache. */
  function loadAsync(entityName, mode) {
    var key = entityName + "|" + modeOf(mode);
    if (cache[key]) return Promise.resolve(cache[key]);
    return new Promise(function (resolve, reject) {
      function withCode(code) {
        getJson(reportsUrl(code, mode), true, function (r) {
          cache[key] = r.value || [];
          resolve(cache[key]);
        }, reject);
      }
      if (typeCodes[entityName] != null) return withCode(typeCodes[entityName]);
      getJson(typeCodeUrl(entityName), true, function (r) {
        typeCodes[entityName] = r.ObjectTypeCode;
        withCode(r.ObjectTypeCode);
      }, reject);
    });
  }

  /**
   * Sync load (the classic ribbon's populate command must answer
   * synchronously). Normally the enable rule has already filled the cache.
   */
  function loadSync(entityName, mode) {
    var key = entityName + "|" + modeOf(mode);
    if (cache[key]) return cache[key];
    function fail(e) { throw e; }
    if (typeCodes[entityName] == null) {
      getJson(typeCodeUrl(entityName), false, function (r) { typeCodes[entityName] = r.ObjectTypeCode; }, fail);
    }
    getJson(reportsUrl(typeCodes[entityName], mode), false, function (r) { cache[key] = r.value || []; }, fail);
    return cache[key];
  }

  /**
   * Enable rule: true when the table has at least one report for this
   * location. Returns a Promise (supported by Unified Interface custom rules).
   * Ribbon parameters: PrimaryEntityTypeName (form) or SelectedEntityTypeName (grid), StringParameter "form" | "grid".
   */
  function hasReports(entityName, mode) {
    if (!entityName) return false;
    return loadAsync(entityName, mode).then(
      function (list) { return list.length > 0; },
      function (e) { console.error(e); return false; }
    );
  }

  /**
   * PopulateQueryCommand handler.
   * Ribbon parameters: CommandProperties, PrimaryEntityTypeName (form) or SelectedEntityTypeName (grid),
   * StringParameter "form" | "grid".
   */
  function populate(commandProperties, entityName, mode) {
    var command = RUN_COMMAND[modeOf(mode)];
    var buttons = "";
    try {
      lastReports = loadSync(entityName, mode);
      for (var i = 0; i < lastReports.length; i++) {
        buttons +=
          '<Button Id="m3.ApplicationRibbon.RunReport.Report.' + i + '" Command="' + command + '" Sequence="' + (i + 1) * 10 + '"' +
          ' LabelText="' + xml(lastReports[i].name) + '" ToolTipTitle="' + xml(lastReports[i].name) + '"/>';
      }
    } catch (e) {
      lastReports = [];
      console.error(e);
    }
    if (!buttons) {
      buttons = '<Button Id="m3.ApplicationRibbon.RunReport.None" Command="' + command + '" Sequence="10" LabelText="No reports available"/>';
    }
    commandProperties.PopulationXML =
      '<Menu Id="m3.ApplicationRibbon.RunReport.Menu"><MenuSection Id="m3.ApplicationRibbon.RunReport.Section" Sequence="10" DisplayMode="Menu16">' +
      '<Controls Id="m3.ApplicationRibbon.RunReport.Controls">' + buttons + "</Controls></MenuSection></Menu>";
  }

  /**
   * Command of every report item.
   * Form: CommandProperties, PrimaryEntityTypeName, PrimaryControl.
   * Grid: CommandProperties, SelectedEntityTypeName, StringParameter "", SelectedControlSelectedItemIds.
   */
  function run(commandProperties, entityName, primaryControl, selectedIds) {
    var m = /\.RunReport\.Report\.(\d+)$/.exec((commandProperties && commandProperties.SourceControlId) || "");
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

  return { hasReports: hasReports, populate: populate, run: run };
})();

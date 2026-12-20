// Parses RDL (2005, 2008, 2010 and 2016 schemas) into the ReportDef model.
// 2005 Table and List regions are converted into the Tablix model so one
// renderer handles all of them.

import type {
  Action,
  BorderDef,
  CellContents,
  ChartItem,
  ChartSeriesDef,
  DataSetDef,
  Expr,
  Filter,
  Group,
  PageBreak,
  PageSection,
  Paragraph,
  ParameterDef,
  ReportDef,
  ReportItem,
  RStyle,
  SortExpr,
  TablixItem,
  TablixMember,
  TextRun,
  Visibility,
} from "./model";
import { bool, kid, kids, parseXml, path, size, text, type El } from "./xml";

const ITEM_TYPES = new Set(["Textbox", "Rectangle", "Image", "Line", "Subreport", "Tablix", "Table", "List", "Matrix", "Chart", "GaugePanel", "Map", "CustomReportItem"]);

class Ctx {
  itemsByName = new Map<string, ReportItem>();
  warnings: string[] = [];
  anon = 0;
  warn(msg: string) {
    if (!this.warnings.includes(msg)) this.warnings.push(msg);
  }
  register(item: ReportItem) {
    this.itemsByName.set(item.name, item);
  }
}

export function parseRdl(xml: string): ReportDef {
  const doc = parseXml(xml);
  const root = doc.documentElement;
  if (root.localName !== "Report") throw new Error("This file is not a report definition (no <Report> element).");
  const ctx = new Ctx();
  const schema = root.namespaceURI ?? "";

  // 2016+ puts Body/Page/Width inside ReportSections/ReportSection.
  const section = path(root, "ReportSections", "ReportSection");
  const host = section ?? root;
  const pageEl = section ? kid(section, "Page") : root;
  const bodyEl = kid(host, "Body");

  const page = {
    width: size(text(pageEl, "PageWidth"), 8.5 * 96),
    height: size(text(pageEl, "PageHeight"), 11 * 96),
    interactiveWidth: size(text(pageEl, "InteractiveWidth"), 0) || undefined,
    interactiveHeight: size(text(pageEl, "InteractiveHeight"), 0) || undefined,
    marginTop: size(text(pageEl, "TopMargin"), 0),
    marginBottom: size(text(pageEl, "BottomMargin"), 0),
    marginLeft: size(text(pageEl, "LeftMargin"), 0),
    marginRight: size(text(pageEl, "RightMargin"), 0),
    columns: parseInt(text(pageEl, "Columns") ?? "1", 10) || 1,
    header: parseSection(kid(pageEl, "PageHeader"), ctx),
    footer: parseSection(kid(pageEl, "PageFooter"), ctx),
    style: parseStyle(section ? kid(pageEl, "Style") : null),
  };
  if (page.columns > 1) ctx.warn("Multi-column page layout is shown as a single column.");

  const report: ReportDef = {
    schema,
    description: text(root, "Description"),
    width: size(text(host, "Width"), page.width - page.marginLeft - page.marginRight),
    body: {
      height: size(text(bodyEl, "Height"), 0),
      items: parseItems(kid(bodyEl, "ReportItems"), ctx),
      style: parseStyle(kid(bodyEl, "Style")),
    },
    page,
    parameters: kids(kid(root, "ReportParameters"), "ReportParameter").map(parseParameter),
    dataSources: kids(kid(root, "DataSources"), "DataSource").map((ds) => ({
      name: ds.getAttribute("Name") ?? "",
      provider: (text(path(ds, "ConnectionProperties"), "DataProvider") ?? "").trim(),
      connectString: text(path(ds, "ConnectionProperties"), "ConnectString"),
      reference: text(ds, "DataSourceReference"),
    })),
    dataSets: kids(kid(root, "DataSets"), "DataSet").map((d) => parseDataSet(d)),
    embeddedImages: {},
    variables: kids(kid(root, "Variables"), "Variable").map((v) => ({ name: v.getAttribute("Name") ?? "", value: text(v, "Value") })),
    code: text(root, "Code"),
    language: text(root, "Language"),
    itemsByName: ctx.itemsByName,
    warnings: ctx.warnings,
  };

  for (const img of kids(kid(root, "EmbeddedImages"), "EmbeddedImage")) {
    report.embeddedImages[img.getAttribute("Name") ?? ""] = {
      mimeType: (text(img, "MIMEType") ?? "image/png").trim(),
      data: (text(img, "ImageData") ?? "").replace(/\s+/g, ""),
    };
  }
  return report;
}

function parseSection(el: El | null, ctx: Ctx): PageSection | undefined {
  if (!el) return undefined;
  return {
    height: size(text(el, "Height"), 0),
    printOnFirstPage: bool(el, "PrintOnFirstPage", false),
    printOnLastPage: bool(el, "PrintOnLastPage", false),
    items: parseItems(kid(el, "ReportItems"), ctx),
    style: parseStyle(kid(el, "Style")),
  };
}

function parseDataSet(d: El): DataSetDef {
  const q = kid(d, "Query");
  return {
    name: d.getAttribute("Name") ?? "",
    dataSourceName: (text(q, "DataSourceName") ?? "").trim(),
    commandText: text(q, "CommandText"),
    commandType: text(q, "CommandType"),
    queryParameters: kids(kid(q, "QueryParameters"), "QueryParameter").map((p) => ({ name: p.getAttribute("Name") ?? "", value: text(p, "Value") })),
    fields: kids(kid(d, "Fields"), "Field").map((f) => ({
      name: f.getAttribute("Name") ?? "",
      dataField: text(f, "DataField"),
      value: text(f, "Value"),
      typeName: text(f, "TypeName"),
    })),
    filters: parseFilters(kid(d, "Filters")),
    sharedDataSetReference: text(path(d, "SharedDataSet"), "SharedDataSetReference"),
  };
}

function parseParameter(p: El): ParameterDef {
  const dv = kid(p, "DefaultValue");
  const vv = kid(p, "ValidValues");
  const dvRef = kid(dv, "DataSetReference");
  const vvRef = kid(vv, "DataSetReference");
  return {
    name: p.getAttribute("Name") ?? "",
    dataType: (text(p, "DataType") ?? "String").trim(),
    prompt: text(p, "Prompt"),
    hidden: bool(p, "Hidden", false) || kid(p, "Prompt") == null,
    nullable: bool(p, "Nullable", false),
    allowBlank: bool(p, "AllowBlank", false),
    multiValue: bool(p, "MultiValue", false),
    defaultValues: dv && !dvRef ? kids(kid(dv, "Values"), "Value").map((v) => (v.getAttribute("xsi:nil") === "true" || v.getAttributeNS?.("http://www.w3.org/2001/XMLSchema-instance", "nil") === "true" ? undefined : (v.textContent ?? ""))) : undefined,
    defaultDataSet: dvRef ? { dataSetName: text(dvRef, "DataSetName") ?? "", valueField: text(dvRef, "ValueField") ?? "" } : undefined,
    validValues: vv && !vvRef ? kids(kid(vv, "ParameterValues"), "ParameterValue").map((v) => ({ value: text(v, "Value"), label: text(v, "Label") })) : undefined,
    validDataSet: vvRef
      ? { dataSetName: text(vvRef, "DataSetName") ?? "", valueField: text(vvRef, "ValueField") ?? "", labelField: text(vvRef, "LabelField") }
      : undefined,
    usedInQuery: text(p, "UsedInQuery"),
  };
}

// ---------------------------------------------------------------- styles

const BORDER_SIDES = ["Default", "Top", "Bottom", "Left", "Right"] as const;

export function parseStyle(el: El | null): RStyle {
  const style: RStyle = { props: {}, border: { default: {} } };
  if (!el) return style;
  for (const c of kids(el)) {
    const n = c.localName;
    if (n === "Border" || n === "TopBorder" || n === "BottomBorder" || n === "LeftBorder" || n === "RightBorder") {
      const b: BorderDef = { color: text(c, "Color"), style: text(c, "Style"), width: text(c, "Width") };
      const key = n === "Border" ? "default" : (n.replace("Border", "").toLowerCase() as "top" | "bottom" | "left" | "right");
      style.border[key] = b;
    } else if (n === "BorderColor" || n === "BorderStyle" || n === "BorderWidth") {
      // 2005 layout: BorderStyle/Default, BorderStyle/Top, ...
      const prop = n === "BorderColor" ? "color" : n === "BorderStyle" ? "style" : "width";
      for (const side of BORDER_SIDES) {
        const v = text(c, side);
        if (v == null) continue;
        const key = side === "Default" ? "default" : (side.toLowerCase() as "top" | "bottom" | "left" | "right");
        const b = (style.border[key] ??= {});
        b[prop] = v;
      }
    } else if (n === "BackgroundImage") {
      style.backgroundImage = { source: (text(c, "Source") ?? "").trim(), value: text(c, "Value"), mimeType: text(c, "MIMEType"), repeat: text(c, "BackgroundRepeat") };
    } else if (kids(c).length === 0) {
      style.props[n] = c.textContent ?? "";
    }
  }
  return style;
}

// ---------------------------------------------------------------- items

function parseItems(container: El | null, ctx: Ctx): ReportItem[] {
  const out: ReportItem[] = [];
  for (const el of kids(container)) {
    if (!ITEM_TYPES.has(el.localName)) continue;
    const item = parseItem(el, ctx);
    if (item) out.push(item);
  }
  // Paint order: ZIndex, then document order.
  return out.map((it, i) => ({ it, i })).sort((a, b) => a.it.zIndex - b.it.zIndex || a.i - b.i).map((x) => x.it);
}

function base(el: El, ctx: Ctx) {
  const name = el.getAttribute("Name") ?? `__item${++ctx.anon}`;
  return {
    name,
    top: size(text(el, "Top")),
    left: size(text(el, "Left")),
    width: size(text(el, "Width")),
    height: size(text(el, "Height")),
    zIndex: parseInt(text(el, "ZIndex") ?? "0", 10) || 0,
    style: parseStyle(kid(el, "Style")),
    visibility: parseVisibility(kid(el, "Visibility")),
    toolTip: text(el, "ToolTip"),
    action: parseAction(el),
    pageBreak: parsePageBreak(el),
    bookmark: text(el, "Bookmark"),
    documentMapLabel: text(el, "DocumentMapLabel") ?? text(el, "Label"),
  };
}

function parseVisibility(el: El | null): Visibility | undefined {
  if (!el) return undefined;
  return { hidden: text(el, "Hidden"), toggleItem: text(el, "ToggleItem")?.trim() };
}

function parsePageBreak(el: El): PageBreak | undefined {
  const pb = kid(el, "PageBreak");
  if (pb) return { location: text(pb, "BreakLocation")?.trim(), disabled: text(pb, "Disabled") };
  // 2005
  const start = bool(el, "PageBreakAtStart");
  const end = bool(el, "PageBreakAtEnd");
  if (start || end) return { location: start && end ? "StartAndEnd" : start ? "Start" : "End" };
  return undefined;
}

function parseAction(el: El): Action | undefined {
  const a = path(el, "ActionInfo", "Actions", "Action") ?? kid(el, "Action");
  if (!a) return undefined;
  const dt = kid(a, "Drillthrough");
  return {
    hyperlink: text(a, "Hyperlink"),
    bookmarkLink: text(a, "BookmarkLink"),
    drillthrough: dt
      ? {
          reportName: text(dt, "ReportName"),
          parameters: kids(kid(dt, "Parameters"), "Parameter").map((p) => ({ name: p.getAttribute("Name") ?? "", value: text(p, "Value"), omit: text(p, "Omit") })),
        }
      : undefined,
  };
}

function parseItem(el: El, ctx: Ctx): ReportItem | null {
  const b = base(el, ctx);
  let item: ReportItem;
  switch (el.localName) {
    case "Textbox":
      item = parseTextbox(el, b);
      break;
    case "Rectangle":
      item = { ...b, type: "Rectangle", items: parseItems(kid(el, "ReportItems"), ctx), keepTogether: bool(el, "KeepTogether") };
      break;
    case "Image":
      item = {
        ...b,
        type: "Image",
        source: (text(el, "Source") ?? "Embedded").trim(),
        value: text(el, "Value"),
        mimeType: text(el, "MIMEType"),
        sizing: (text(el, "Sizing") ?? "AutoSize").trim(),
      };
      break;
    case "Line":
      item = { ...b, type: "Line" };
      break;
    case "Subreport":
      item = {
        ...b,
        type: "Subreport",
        reportName: (text(el, "ReportName") ?? "").trim(),
        parameters: kids(kid(el, "Parameters"), "Parameter").map((p) => ({ name: p.getAttribute("Name") ?? "", value: text(p, "Value"), omit: text(p, "Omit") })),
        noRowsMessage: text(el, "NoRowsMessage") ?? text(el, "NoRows"),
      };
      break;
    case "Tablix":
      item = parseTablix(el, b, ctx);
      break;
    case "Table":
      item = parseTable2005(el, b, ctx);
      break;
    case "List":
      item = parseList2005(el, b, ctx);
      break;
    case "Chart":
      item = parseChart(el, b);
      break;
    default:
      ctx.warn(`${el.localName} report items are not supported yet and are shown as an empty box.`);
      item = { ...b, type: "Unsupported", originalType: el.localName };
  }
  ctx.register(item);
  return item;
}

function parseTextbox(el: El, b: ReturnType<typeof base>): ReportItem {
  const paragraphs: Paragraph[] = [];
  const parasEl = kid(el, "Paragraphs");
  if (parasEl) {
    for (const p of kids(parasEl, "Paragraph")) {
      const runs: TextRun[] = kids(kid(p, "TextRuns"), "TextRun").map((r) => ({
        value: text(r, "Value"),
        style: parseStyle(kid(r, "Style")),
        markupType: text(r, "MarkupType")?.trim(),
        toolTip: text(r, "ToolTip"),
        action: parseAction(r),
      }));
      paragraphs.push({
        runs,
        style: parseStyle(kid(p, "Style")),
        listStyle: text(p, "ListStyle")?.trim(),
        listLevel: parseInt(text(p, "ListLevel") ?? "0", 10) || 0,
        leftIndent: text(p, "LeftIndent"),
        rightIndent: text(p, "RightIndent"),
        hangingIndent: text(p, "HangingIndent"),
        spaceBefore: text(p, "SpaceBefore"),
        spaceAfter: text(p, "SpaceAfter"),
      });
    }
  } else {
    // 2005: a single Value; text styles live on the textbox style.
    paragraphs.push({ runs: [{ value: text(el, "Value"), style: { props: {}, border: { default: {} } } }], style: { props: {}, border: { default: {} } } });
  }
  const runs = paragraphs.flatMap((p) => p.runs);
  const valueExpr = runs.length === 1 ? runs[0].value : undefined;
  const sortEl = kid(el, "UserSort");
  return {
    ...b,
    type: "Textbox",
    paragraphs,
    canGrow: bool(el, "CanGrow", false),
    canShrink: bool(el, "CanShrink", false),
    hideDuplicates: text(el, "HideDuplicates"),
    toggleImageInitial: text(path(el, "ToggleImage"), "InitialState"),
    valueExpr: valueExpr ?? (runs.length ? runs.map((r) => r.value ?? "").join("") : undefined),
    userSort: sortEl ? { sortExpression: text(sortEl, "SortExpression"), scope: text(sortEl, "SortExpressionScope") } : undefined,
  };
}

// ---------------------------------------------------------------- tablix

function parseFilters(el: El | null): Filter[] {
  return kids(el, "Filter").map((f) => ({
    expression: text(f, "FilterExpression"),
    operator: (text(f, "Operator") ?? "Equal").trim(),
    values: kids(kid(f, "FilterValues"), "FilterValue").map((v) => v.textContent ?? ""),
  }));
}

function parseSort(el: El | null): SortExpr[] {
  // 2008+: SortExpressions/SortExpression ; 2005: Sorting/SortBy
  if (!el) return [];
  const items = el.localName === "Sorting" ? kids(el, "SortBy") : kids(el, "SortExpression");
  return items.map((s) => ({
    value: text(s, "Value") ?? text(s, "SortExpression"),
    direction: (text(s, "Direction") ?? "Ascending").trim() === "Descending" ? "Descending" : "Ascending",
  }));
}

function parseGroup(el: El | null): Group | undefined {
  if (!el) return undefined;
  return {
    name: el.getAttribute("Name") ?? "",
    expressions: kids(kid(el, "GroupExpressions"), "GroupExpression").map((g) => g.textContent ?? ""),
    filters: parseFilters(kid(el, "Filters")),
    pageBreak: parsePageBreak(el),
    parent: text(el, "Parent"),
  };
}

function parseCell(el: El | null, ctx: Ctx): CellContents | null {
  if (!el) return null;
  const cc = kid(el, "CellContents");
  if (!cc) return null;
  const itemEl = kids(cc).find((c) => ITEM_TYPES.has(c.localName));
  return {
    item: itemEl ? parseItem(itemEl, ctx) : null,
    colSpan: parseInt(text(cc, "ColSpan") ?? "1", 10) || 1,
    rowSpan: parseInt(text(cc, "RowSpan") ?? "1", 10) || 1,
  };
}

function parseMembers(el: El | null, ctx: Ctx): TablixMember[] {
  return kids(kid(el, "TablixMembers"), "TablixMember").map((m) => {
    const header = kid(m, "TablixHeader");
    return {
      group: parseGroup(kid(m, "Group")),
      sort: parseSort(kid(m, "SortExpressions")),
      header: header ? { size: size(text(header, "Size")), cell: parseCell(header, ctx) ?? { item: null, colSpan: 1, rowSpan: 1 } } : undefined,
      children: parseMembers(m, ctx),
      visibility: parseVisibility(kid(m, "Visibility")),
      keepWithGroup: text(m, "KeepWithGroup")?.trim(),
      repeatOnNewPage: bool(m, "RepeatOnNewPage"),
      keepTogether: bool(m, "KeepTogether"),
      hideIfNoRows: bool(m, "HideIfNoRows"),
    };
  });
}

function parseTablix(el: El, b: ReturnType<typeof base>, ctx: Ctx): TablixItem {
  const body = kid(el, "TablixBody");
  return {
    ...b,
    type: "Tablix",
    dataSetName: text(el, "DataSetName")?.trim(),
    columns: kids(kid(body, "TablixColumns"), "TablixColumn").map((c) => size(text(c, "Width"))),
    rows: kids(kid(body, "TablixRows"), "TablixRow").map((r) => ({
      height: size(text(r, "Height")),
      cells: kids(kid(r, "TablixCells"), "TablixCell").map((c) => parseCell(c, ctx)),
    })),
    columnHierarchy: parseMembers(kid(el, "TablixColumnHierarchy"), ctx),
    rowHierarchy: parseMembers(kid(el, "TablixRowHierarchy"), ctx),
    corner: kids(kid(kid(el, "TablixCorner"), "TablixCornerRows"), "TablixCornerRow").map((r) => kids(r, "TablixCornerCell").map((c) => parseCell(c, ctx))),
    filters: parseFilters(kid(el, "Filters")),
    sort: parseSort(kid(el, "SortExpressions")),
    noRowsMessage: text(el, "NoRowsMessage"),
    groupsBeforeRowHeaders: parseInt(text(el, "GroupsBeforeRowHeaders") ?? "0", 10) || 0,
    repeatColumnHeaders: bool(el, "RepeatColumnHeaders"),
    repeatRowHeaders: bool(el, "RepeatRowHeaders"),
    keepTogether: bool(el, "KeepTogether"),
  };
}

// 2005 Table → Tablix
function parseTable2005(el: El, b: ReturnType<typeof base>, ctx: Ctx): TablixItem {
  const colEls = kids(kid(el, "TableColumns"), "TableColumn");
  const columns = colEls.map((c) => size(text(c, "Width")));
  const rows: TablixItem["rows"] = [];

  const rowsOf = (section: El | null, opts: { repeat?: boolean; keep?: string }): TablixMember[] =>
    kids(kid(section, "TableRows"), "TableRow").map((r) => {
      const cells: (CellContents | null)[] = [];
      for (const c of kids(kid(r, "TableCells"), "TableCell")) {
        const itemEl = kids(kid(c, "ReportItems")).find((x) => ITEM_TYPES.has(x.localName));
        const colSpan = parseInt(text(c, "ColSpan") ?? "1", 10) || 1;
        cells.push({ item: itemEl ? parseItem(itemEl, ctx) : null, colSpan, rowSpan: 1 });
        for (let i = 1; i < colSpan; i++) cells.push(null);
      }
      while (cells.length < columns.length) cells.push(null);
      rows.push({ height: size(text(r, "Height")), cells });
      return { sort: [], children: [], visibility: parseVisibility(kid(r, "Visibility")), repeatOnNewPage: opts.repeat, keepWithGroup: opts.keep };
    });

  const header = kid(el, "Header");
  const top: TablixMember[] = rowsOf(header, { repeat: bool(header, "RepeatOnNewPage"), keep: "After" });

  const groups = kids(kid(el, "TableGroups"), "TableGroup");
  const details = kid(el, "Details");
  const build = (i: number): TablixMember => {
    if (i >= groups.length) {
      const g = parseGroup(kid(details, "Grouping")) ?? { name: `${b.name}_Details`, expressions: [], filters: [] };
      return { group: g, sort: parseSort(kid(details, "Sorting")), children: rowsOf(details, {}), visibility: parseVisibility(kid(details, "Visibility")) };
    }
    const tg = groups[i];
    const gh = kid(tg, "Header");
    const children = [...rowsOf(gh, { repeat: bool(gh, "RepeatOnNewPage"), keep: "After" })];
    children.push(details || i + 1 < groups.length ? build(i + 1) : { sort: [], children: [] });
    children.push(...rowsOf(kid(tg, "Footer"), { keep: "Before" }));
    return {
      group: parseGroup(kid(tg, "Grouping")),
      sort: parseSort(kid(tg, "Sorting")),
      children,
      visibility: parseVisibility(kid(tg, "Visibility")),
    };
  };
  // Order matters: rows must be pushed in display order, so build sequentially.
  const middle = groups.length || details ? [build(0)] : [];
  const footer = kid(el, "Footer");
  const bottom = rowsOf(footer, { repeat: bool(footer, "RepeatOnNewPage"), keep: "Before" });

  return {
    ...b,
    type: "Tablix",
    dataSetName: text(el, "DataSetName")?.trim(),
    columns,
    rows,
    columnHierarchy: colEls.map((c) => ({ sort: [], children: [], visibility: parseVisibility(kid(c, "Visibility")) })),
    rowHierarchy: [...top, ...middle, ...bottom],
    corner: [],
    filters: parseFilters(kid(el, "Filters")),
    sort: parseSort(kid(el, "Sorting")),
    noRowsMessage: text(el, "NoRows"),
  };
}

// 2005 List → single-cell Tablix with a rectangle
function parseList2005(el: El, b: ReturnType<typeof base>, ctx: Ctx): TablixItem {
  const rect: ReportItem = {
    ...b,
    name: `${b.name}_contents`,
    top: 0,
    left: 0,
    visibility: undefined,
    action: undefined,
    pageBreak: undefined,
    type: "Rectangle",
    items: parseItems(kid(el, "ReportItems"), ctx),
  };
  const g = parseGroup(kid(el, "Grouping")) ?? { name: `${b.name}_Details`, expressions: [], filters: [] };
  return {
    ...b,
    style: { props: {}, border: { default: {} } },
    type: "Tablix",
    dataSetName: text(el, "DataSetName")?.trim(),
    columns: [b.width],
    rows: [{ height: b.height, cells: [{ item: rect, colSpan: 1, rowSpan: 1 }] }],
    columnHierarchy: [{ sort: [], children: [] }],
    rowHierarchy: [{ group: g, sort: parseSort(kid(el, "Sorting")), children: [] }],
    corner: [],
    filters: parseFilters(kid(el, "Filters")),
    sort: [],
    noRowsMessage: text(el, "NoRows"),
  };
}

// ---------------------------------------------------------------- charts

function parseChart(el: El, b: ReturnType<typeof base>): ChartItem {
  const chart: ChartItem = {
    ...b,
    type: "Chart",
    dataSetName: text(el, "DataSetName")?.trim(),
    chartType: "Column",
    categoryGroups: [],
    seriesGroups: [],
    series: [],
    legend: true,
    filters: parseFilters(kid(el, "Filters")),
    palette: text(el, "Palette")?.trim(),
    noDataMessage: text(el, "NoDataMessage") ?? text(el, "NoRows"),
  };

  if (kid(el, "ChartData") && kid(kid(el, "ChartData"), "ChartSeriesCollection")) {
    // 2008+ chart
    const walkMembers = (m: El | null, groups: Group[], setLabel: (l: Expr) => void) => {
      for (const cm of kids(kid(m, "ChartMembers"), "ChartMember")) {
        const g = parseGroup(kid(cm, "Group"));
        if (g) groups.push(g);
        const lbl = text(cm, "Label");
        if (lbl) setLabel(lbl);
        walkMembers(cm, groups, setLabel);
        break; // first branch only
      }
    };
    walkMembers(kid(el, "ChartCategoryHierarchy"), chart.categoryGroups, (l) => (chart.categoryLabel = l));
    const seriesLabels: Expr[] = [];
    for (const cm of kids(kid(kid(el, "ChartSeriesHierarchy"), "ChartMembers"), "ChartMember")) {
      const g = parseGroup(kid(cm, "Group"));
      if (g) {
        chart.seriesGroups.push(g);
        chart.seriesLabel = text(cm, "Label");
      }
      seriesLabels.push(text(cm, "Label"));
    }
    kids(kid(kid(el, "ChartData"), "ChartSeriesCollection"), "ChartSeries").forEach((s, i) => {
      const dp = path(s, "ChartDataPoints", "ChartDataPoint");
      const vals = kid(dp, "ChartDataPointValues");
      const lbl = kid(dp, "ChartDataLabel");
      const def: ChartSeriesDef = {
        name: chart.seriesGroups.length ? "" : (seriesLabels[i] ?? s.getAttribute("Name") ?? `Series ${i + 1}`),
        type: (text(s, "Type") ?? "Column").trim(),
        subtype: text(s, "Subtype")?.trim(),
        value: text(vals, "Y") ?? text(vals, "Size"),
        color: text(kid(dp, "Style"), "Color"),
        showLabel: lbl ? bool(lbl, "Visible") : false,
        label: text(lbl, "Label"),
        labelFormat: text(kid(lbl, "Style"), "Format"),
      };
      chart.series.push(def);
    });
    chart.chartType = chart.series[0]?.type ?? "Column";
    chart.subtype = chart.series[0]?.subtype;
    chart.title = text(path(el, "ChartTitles", "ChartTitle"), "Caption");
    const legend = path(el, "ChartLegends", "ChartLegend");
    chart.legend = legend ? !bool(legend, "Hidden") : false;
    const area = path(el, "ChartAreas", "ChartArea");
    chart.categoryAxisTitle = text(path(area, "ChartCategoryAxes", "ChartAxis", "ChartAxisTitle"), "Caption");
    const vAxis = path(area, "ChartValueAxes", "ChartAxis");
    chart.valueAxisTitle = text(kid(vAxis, "ChartAxisTitle"), "Caption");
    chart.valueFormat = text(kid(vAxis, "Style"), "Format");
  } else {
    // 2005 chart
    chart.chartType = (text(el, "Type") ?? "Column").trim();
    chart.subtype = text(el, "Subtype")?.trim();
    for (const cg of kids(kid(el, "CategoryGroupings"), "CategoryGrouping")) {
      const dyn = kid(cg, "DynamicCategories");
      const g = parseGroup(kid(dyn, "Grouping"));
      if (g) chart.categoryGroups.push(g);
      chart.categoryLabel ??= text(dyn, "Label");
    }
    const statics: string[] = [];
    for (const sg of kids(kid(el, "SeriesGroupings"), "SeriesGrouping")) {
      const dyn = kid(sg, "DynamicSeries");
      const g = parseGroup(kid(dyn, "Grouping"));
      if (g) {
        chart.seriesGroups.push(g);
        chart.seriesLabel = text(dyn, "Label");
      }
      for (const sm of kids(kid(sg, "StaticSeries"), "StaticMember")) statics.push(text(sm, "Label") ?? "");
    }
    kids(kid(el, "ChartData"), "ChartSeries").forEach((s, i) => {
      const dp = path(s, "DataPoints", "DataPoint");
      const lbl = kid(dp, "DataLabel");
      chart.series.push({
        name: statics[i] ?? `Series ${i + 1}`,
        type: chart.chartType,
        subtype: chart.subtype,
        value: text(path(dp, "DataValues", "DataValue"), "Value"),
        showLabel: lbl ? bool(lbl, "Visible") : false,
        label: text(lbl, "Value"),
        labelFormat: text(kid(lbl, "Style"), "Format"),
      });
    });
    chart.title = text(kid(el, "Title"), "Caption");
    chart.legend = bool(kid(el, "Legend"), "Visible", false);
    chart.categoryAxisTitle = text(path(el, "CategoryAxis", "Axis", "Title"), "Caption");
    chart.valueAxisTitle = text(path(el, "ValueAxis", "Axis", "Title"), "Caption");
    chart.valueFormat = text(path(el, "ValueAxis", "Axis", "Style"), "Format");
  }
  return chart;
}

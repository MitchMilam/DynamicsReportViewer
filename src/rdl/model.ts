// In-memory model of an RDL report definition. Values that may be
// expressions are kept as raw strings (`Expr`): a string starting with "="
// is evaluated, anything else is a constant.

export type Expr = string | undefined;

export interface BorderDef {
  color?: Expr;
  style?: Expr;
  width?: Expr;
}

export interface RStyle {
  /** Flat style properties: BackgroundColor, Color, FontFamily, FontSize, FontWeight, FontStyle,
   *  TextDecoration, TextAlign, VerticalAlign, Padding*, Format, LineHeight, Language, ... */
  props: Record<string, Expr>;
  border: { default: BorderDef; top?: BorderDef; bottom?: BorderDef; left?: BorderDef; right?: BorderDef };
  backgroundImage?: { source: string; value: Expr; mimeType?: Expr; repeat?: Expr };
}

export interface Visibility {
  hidden?: Expr;
  toggleItem?: string;
}

export interface Action {
  hyperlink?: Expr;
  bookmarkLink?: Expr;
  drillthrough?: { reportName: Expr; parameters: { name: string; value: Expr; omit?: Expr }[] };
}

export interface PageBreak {
  location?: string; // Start | End | StartAndEnd | Between
  disabled?: Expr;
}

interface ItemBase {
  name: string;
  top: number;
  left: number;
  width: number;
  height: number;
  zIndex: number;
  style: RStyle;
  visibility?: Visibility;
  toolTip?: Expr;
  action?: Action;
  pageBreak?: PageBreak;
  bookmark?: Expr;
  documentMapLabel?: Expr;
}

export interface TextRun {
  value: Expr;
  style: RStyle;
  markupType?: string; // None | HTML
  toolTip?: Expr;
  action?: Action;
}

export interface Paragraph {
  runs: TextRun[];
  style: RStyle;
  listStyle?: string;
  listLevel?: number;
  leftIndent?: Expr;
  rightIndent?: Expr;
  hangingIndent?: Expr;
  spaceBefore?: Expr;
  spaceAfter?: Expr;
}

export interface TextboxItem extends ItemBase {
  type: "Textbox";
  paragraphs: Paragraph[];
  canGrow: boolean;
  canShrink: boolean;
  hideDuplicates?: string;
  /** Initial toggle image state, if this textbox toggles another item. */
  toggleImageInitial?: Expr;
  /** The single-value expression of the textbox (first run), used for ReportItems!x.Value. */
  valueExpr: Expr;
  userSort?: { sortExpression: Expr; scope?: string };
}

export interface RectangleItem extends ItemBase {
  type: "Rectangle";
  items: ReportItem[];
  keepTogether?: boolean;
}

export interface ImageItem extends ItemBase {
  type: "Image";
  source: string; // Embedded | External | Database
  value: Expr;
  mimeType?: Expr;
  sizing: string; // AutoSize | Fit | FitProportional | Clip
}

export interface LineItem extends ItemBase {
  type: "Line";
}

export interface SubreportItem extends ItemBase {
  type: "Subreport";
  reportName: string;
  parameters: { name: string; value: Expr; omit?: Expr }[];
  noRowsMessage?: Expr;
}

export interface Filter {
  expression: Expr;
  operator: string;
  values: Expr[];
}

export interface SortExpr {
  value: Expr;
  direction: "Ascending" | "Descending";
}

export interface Group {
  name: string;
  expressions: Expr[];
  filters: Filter[];
  pageBreak?: PageBreak;
  parent?: Expr;
}

export interface CellContents {
  item: ReportItem | null;
  colSpan: number;
  rowSpan: number;
}

export interface TablixMember {
  group?: Group;
  sort: SortExpr[];
  header?: { size: number; cell: CellContents };
  children: TablixMember[];
  visibility?: Visibility;
  keepWithGroup?: string;
  repeatOnNewPage?: boolean;
  keepTogether?: boolean;
  hideIfNoRows?: boolean;
}

export interface TablixItem extends ItemBase {
  type: "Tablix";
  dataSetName?: string;
  columns: number[];
  rows: { height: number; cells: (CellContents | null)[] }[];
  columnHierarchy: TablixMember[];
  rowHierarchy: TablixMember[];
  corner: (CellContents | null)[][];
  filters: Filter[];
  sort: SortExpr[];
  noRowsMessage?: Expr;
  groupsBeforeRowHeaders?: number;
  repeatColumnHeaders?: boolean;
  repeatRowHeaders?: boolean;
  keepTogether?: boolean;
}

export interface ChartSeriesDef {
  name: string;
  type: string;
  subtype?: string;
  value: Expr;
  label?: Expr;
  color?: Expr;
  showLabel?: boolean;
  labelFormat?: Expr;
}

export interface ChartItem extends ItemBase {
  type: "Chart";
  dataSetName?: string;
  chartType: string;
  subtype?: string;
  categoryGroups: Group[];
  categoryLabel?: Expr;
  seriesGroups: Group[];
  seriesLabel?: Expr;
  series: ChartSeriesDef[];
  title?: Expr;
  palette?: string;
  legend: boolean;
  filters: Filter[];
  noDataMessage?: Expr;
  categoryAxisTitle?: Expr;
  valueAxisTitle?: Expr;
  valueFormat?: Expr;
}

export interface UnsupportedItem extends ItemBase {
  type: "Unsupported";
  originalType: string;
}

export type ReportItem =
  | TextboxItem
  | RectangleItem
  | ImageItem
  | LineItem
  | SubreportItem
  | TablixItem
  | ChartItem
  | UnsupportedItem;

export interface FieldDef {
  name: string;
  dataField?: string;
  value?: Expr;
  typeName?: string;
}

export interface QueryParameterDef {
  name: string;
  value: Expr;
}

export interface DataSetDef {
  name: string;
  dataSourceName: string;
  commandText: Expr;
  commandType?: string;
  queryParameters: QueryParameterDef[];
  fields: FieldDef[];
  filters: Filter[];
  sharedDataSetReference?: string;
}

export interface DataSourceDef {
  name: string;
  provider: string; // MSCRMFETCH | SQL | ...
  connectString?: string;
  reference?: string;
}

export interface ParameterDef {
  name: string;
  dataType: string; // String | Boolean | DateTime | Integer | Float
  prompt?: string;
  hidden: boolean;
  nullable: boolean;
  allowBlank: boolean;
  multiValue: boolean;
  defaultValues?: Expr[];
  defaultDataSet?: { dataSetName: string; valueField: string };
  validValues?: { value: Expr; label: Expr }[];
  validDataSet?: { dataSetName: string; valueField: string; labelField?: string };
  usedInQuery?: string;
}

export interface PageDef {
  width: number;
  height: number;
  interactiveWidth?: number;
  interactiveHeight?: number;
  marginTop: number;
  marginBottom: number;
  marginLeft: number;
  marginRight: number;
  columns: number;
  header?: PageSection;
  footer?: PageSection;
  style: RStyle;
}

export interface PageSection {
  height: number;
  printOnFirstPage: boolean;
  printOnLastPage: boolean;
  items: ReportItem[];
  style: RStyle;
}

export interface ReportDef {
  schema: string;
  name?: string;
  description?: string;
  width: number;
  body: { height: number; items: ReportItem[]; style: RStyle };
  page: PageDef;
  parameters: ParameterDef[];
  dataSources: DataSourceDef[];
  dataSets: DataSetDef[];
  embeddedImages: Record<string, { mimeType: string; data: string }>;
  variables: { name: string; value: Expr }[];
  code?: string;
  language?: Expr;
  /** Every report item by name, for ReportItems!x lookups and toggles. */
  itemsByName: Map<string, ReportItem>;
  /** Unsupported features found while parsing (shown as warnings). */
  warnings: string[];
}

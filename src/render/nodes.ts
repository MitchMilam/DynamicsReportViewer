// Evaluated report tree: every expression has been resolved, groups have
// been expanded into rows, hidden items are marked. The React renderer and
// the exporters work from this tree.

import type { Box, TextStyle } from "./style";

export interface EAction {
  hyperlink?: string;
  bookmark?: string;
  drillthrough?: { reportName: string; parameters: { name: string; value: unknown }[] };
}

interface Base {
  key: string;
  name: string;
  left: number;
  top: number;
  width: number;
  height: number;
  box: Box;
  tooltip?: string;
  action?: EAction;
  bookmark?: string;
  breakBefore?: boolean;
  breakAfter?: boolean;
}

export interface ERun {
  text: string;
  style: TextStyle;
  html?: boolean;
  action?: EAction;
  tooltip?: string;
}

export interface EParagraph {
  runs: ERun[];
  align: string;
  leftIndent: number;
  rightIndent: number;
  hangingIndent: number;
  spaceBefore: number;
  spaceAfter: number;
  listStyle?: string;
  listLevel: number;
  listIndex: number;
}

export interface EText extends Base {
  kind: "text";
  paragraphs: EParagraph[];
  canGrow: boolean;
  canShrink: boolean;
  value: unknown;
  /** Shown as a +/- toggle; `key` identifies the toggle state. */
  toggle?: { key: string; expanded: boolean };
  isNumeric: boolean;
}

export interface ERect extends Base {
  kind: "rect";
  children: ENode[];
  designHeight: number;
}

export interface EImage extends Base {
  kind: "image";
  src: string | null;
  sizing: string;
}

export interface ELine extends Base {
  kind: "line";
}

export interface ECell {
  colSpan: number;
  rowSpan: number;
  node: ENode | null;
  /** Width of the cell (sum of spanned columns). */
  width: number;
}

export interface ERow {
  height: number;
  cells: (ECell | null)[]; // null = covered by a span
  repeat: boolean;
  breakBefore: boolean;
  /** False when a row-spanning cell from an earlier row continues into this row. */
  breakable: boolean;
}

export interface ETable extends Base {
  kind: "table";
  columns: number[];
  rows: ERow[];
  noRows?: string;
}

export interface EChart extends Base {
  kind: "chart";
  chartType: string;
  subtype?: string;
  title?: string;
  categories: string[];
  series: { name: string; values: (number | null)[]; color?: string; type: string; labels?: string[] }[];
  legend: boolean;
  categoryAxisTitle?: string;
  valueAxisTitle?: string;
  valueFormat?: string;
  palette?: string;
  noData?: string;
}

export interface EMessage extends Base {
  kind: "message";
  text: string;
}

export interface EHidden extends Base {
  kind: "hidden";
}

export type ENode = EText | ERect | EImage | ELine | ETable | EChart | EMessage | EHidden;

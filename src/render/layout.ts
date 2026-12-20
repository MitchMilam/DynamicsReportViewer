// Band layout and pagination.
//
// Report items are absolutely positioned in the RDL, but they can grow. To
// get SSRS's "items below are pushed down" behaviour, items whose vertical
// ranges overlap form a band; bands stack vertically keeping the designed
// gaps, and inside a band items are stacked in one CSS grid cell so the band
// is as tall as its tallest item.

import type { ENode, ETable } from "./nodes";

export interface Band {
  top: number;
  bottom: number;
  nodes: ENode[];
  /** Designed space between the previous band's bottom and this band's top. */
  gap: number;
  breakBefore: boolean;
  breakAfter: boolean;
  /** A table directly in this band that may be split across pages. */
  split?: ETable;
}

export function makeBands(nodes: ENode[]): Band[] {
  const sorted = [...nodes].sort((a, b) => a.top - b.top || a.left - b.left);
  const bands: Band[] = [];
  for (const n of sorted) {
    const top = n.kind === "line" ? Math.min(n.top, n.top + n.height) : n.top;
    const bottom = n.kind === "line" ? Math.max(n.top, n.top + n.height) : n.top + n.height;
    const cur = bands[bands.length - 1];
    if (cur && top < cur.bottom - 0.5) {
      cur.nodes.push(n);
      cur.bottom = Math.max(cur.bottom, bottom);
    } else {
      bands.push({ top, bottom, nodes: [n], gap: 0, breakBefore: false, breakAfter: false });
    }
  }
  let prevBottom = 0;
  for (const b of bands) {
    b.gap = Math.max(0, b.top - prevBottom);
    prevBottom = b.bottom;
    b.breakBefore = b.nodes.some((n) => n.kind !== "hidden" && n.breakBefore);
    b.breakAfter = b.nodes.some((n) => n.kind !== "hidden" && n.breakAfter);
    const tables = b.nodes.filter((n): n is ETable => n.kind === "table" && n.rows.length > 1);
    if (tables.length) b.split = tables.reduce((a, t) => (t.rows.length > a.rows.length ? t : a));
  }
  return bands;
}

// ---------------------------------------------------------------- pagination

export interface BandMeasure {
  height: number;
  /** Offset of the split table's top from the band's top. */
  tableTop?: number;
  rowHeights?: number[];
  /** Bottom of the band's other (non-split) items, from the band's top. */
  othersBottom?: number;
}

export interface Fragment {
  band: number;
  gap: number;
  /** Rows of the split table shown in this fragment; absent = whole band. */
  rows?: { start: number; end: number; header: number[] };
  first: boolean;
}

export interface PagePlan {
  fragments: Fragment[];
}

export function paginate(bands: Band[], measures: BandMeasure[], pageHeight: number): PagePlan[] {
  const pages: PagePlan[] = [{ fragments: [] }];
  let y = 0;
  const newPage = () => {
    pages.push({ fragments: [] });
    y = 0;
  };
  const cur = () => pages[pages.length - 1];

  bands.forEach((b, bi) => {
    const m = measures[bi] ?? { height: b.bottom - b.top };
    if (b.breakBefore && y > 0) newPage();
    let gap = y === 0 && pages.length > 1 ? 0 : b.gap;
    // Items beside a split table can't be split: if they don't fit on this page, or the band
    // fits whole on a fresh page, start a new page first.
    if (y > 0 && b.split && y + gap + m.height > pageHeight + 0.5) {
      const others = m.othersBottom ?? 0;
      if (y + gap + others > pageHeight + 0.5 || (others > 0 && m.height <= pageHeight)) {
        newPage();
        gap = 0;
      }
    }
    if (y + gap + m.height <= pageHeight + 0.5 || (!b.split && y === 0)) {
      cur().fragments.push({ band: bi, gap, first: true });
      y += gap + m.height;
    } else if (b.split && m.rowHeights && m.tableTop !== undefined) {
      const rows = b.split.rows;
      const rh = m.rowHeights;
      const header: number[] = [];
      for (let i = 0; i < rows.length && rows[i].repeat; i++) header.push(i);
      const headerH = header.reduce((s, i) => s + rh[i], 0);
      let start = 0;
      let first = true;
      let g = gap;
      while (start < rows.length) {
        const lead = first ? m.tableTop : 0;
        const withHeader = !first && header.length > 0 && start >= header.length;
        let used = y + g + lead + (withHeader ? headerH : 0);
        let end = start;
        let lastBreak = -1;
        while (end < rows.length) {
          if (end > start && rows[end].breakBefore) {
            lastBreak = end;
            break;
          }
          if (used + rh[end] > pageHeight + 0.5 && end > start) break;
          used += rh[end];
          end++;
          if (end < rows.length && rows[end].breakable) lastBreak = end;
        }
        if (end < rows.length) {
          // back up to the last row where a break is allowed (not inside a row span)
          if (!rows[end].breakable && lastBreak > start) end = lastBreak;
          // don't leave only header rows behind
          if (end <= header.length && first && y > 0) {
            newPage();
            g = 0;
            continue;
          }
        }
        if (end === start) end = start + 1;
        cur().fragments.push({ band: bi, gap: g, first, rows: { start, end, header: withHeader ? header : [] } });
        const fragHeight = lead + (withHeader ? headerH : 0) + rh.slice(start, end).reduce((s, x) => s + x, 0);
        y += g + fragHeight;
        if (end >= rows.length) {
          // remaining band content below the table (if any) is part of the last fragment's height
          const tail = m.height - (m.tableTop + rh.reduce((s, x) => s + x, 0));
          if (tail > 0) y += tail;
          break;
        }
        start = end;
        first = false;
        newPage();
        g = 0;
      }
    } else {
      newPage();
      cur().fragments.push({ band: bi, gap: 0, first: true });
      y = m.height;
    }
    if (b.breakAfter && bi < bands.length - 1) newPage();
  });
  // drop trailing empty pages
  while (pages.length > 1 && pages[pages.length - 1].fragments.length === 0) pages.pop();
  return pages;
}

import { describe, expect, it } from "vitest";
import { evaluate, type EvalCtx, type ReportRuntime } from "./eval";
import { formatNumber, formatDate } from "./format";

const rt = {
  def: { variables: [] },
  culture: undefined,
  parameters: { cbDisplayChoices: { value: [1, 3], label: ["a", "b"], multi: true }, CRM_UserTimeZoneName: { value: "x", label: "x", multi: false } },
  dataSets: { DS: [{ a: 1, b: "x" }, { a: 2, b: "y" }, { a: null, b: "x" }] },
  globals: {},
  user: {},
  variables: new Map(),
} as unknown as ReportRuntime;
const rows = rt.dataSets.DS;
const ctx: EvalCtx = { rt, scope: { kind: "dataset", name: "DS", rows }, row: rows[0] };
const ev = (s: string, c: EvalCtx = ctx) => evaluate("=" + s, c);

describe("expressions", () => {
  it("operators", () => {
    expect(ev('1 + 2 * 3')).toBe(7);
    expect(ev('"a" & 1 & Nothing')).toBe("a1");
    expect(ev('"a" + "b"')).toBe("ab");
    expect(ev('Not (1 > 2) And True')).toBe(true);
    expect(ev('7 \\ 2')).toBe(3);
    expect(ev('7 Mod 2')).toBe(1);
    expect(ev('Nothing = ""')).toBe(true);
  });
  it("fields and aggregates", () => {
    expect(ev("Fields!a.Value")).toBe(1);
    expect(ev("Sum(Fields!a.Value)")).toBe(3);
    expect(ev('Sum(Fields!a.Value, "DS")')).toBe(3);
    expect(ev("Count(Fields!a.Value)")).toBe(2);
    expect(ev("CountDistinct(Fields!b.Value)")).toBe(2);
    expect(ev('First(Fields!b.Value, "DS")')).toBe("x");
    expect(ev("IsNothing(Fields!zzz.Value)")).toBe(true);
    expect(ev("Fields!a.Value is nothing")).toBe(false);
  });
  it("functions", () => {
    expect(ev('Not(instr(join(Parameters!cbDisplayChoices.Value,","),"3")>0)')).toBe(false);
    expect(ev('Not(instr(join(Parameters!cbDisplayChoices.Value,","),"4")>0)')).toBe(true);
    expect(ev('IIF(1=1, "y", "n")')).toBe("y");
    expect(ev('Left("hello", 2) & Mid("hello", 2, 3) & Right("hello", 1)')).toBe("heello");
    expect(ev('String.Format("Page {0} of {1}", Format(Globals!PageNumber, "#,##0"), Format(Globals!TotalPages, "#,##0"))', { ...ctx, page: { number: 2, total: 12 } })).toBe("Page 2 of 12");
    expect(ev('"abc".ToUpper()')).toBe("ABC");
    expect(ev('CDate("2024-01-05").Year')).toBe(2024);
    expect(ev('Microsoft.Crm.Reporting.RdlHelper.DateTimeUtility.ConvertUtcToLocalTime(DateTime.UtcNow, Parameters!CRM_UserTimeZoneName.Value)')).toBeInstanceOf(Date);
    expect(ev('Fields!a.Value.ToString()')).toBe("1");
    expect(ev('cdec(0)')).toBe(0);
    expect(ev('Switch(1=2, "a", 2=2, "b")')).toBe("b");
    expect(ev("Today")).toBeInstanceOf(Date);
  });
});

describe("formatting", () => {
  it("numbers", () => {
    expect(formatNumber(1234.5, "C")).toBe("$1,234.50");
    expect(formatNumber(-1234.5, "C")).toBe("($1,234.50)");
    expect(formatNumber(1234.5, "N0")).toBe("1,235");
    expect(formatNumber(0.125, "P1")).toBe("12.5%");
    expect(formatNumber(1234.5, "#,##0.00")).toBe("1,234.50");
    expect(formatNumber(-5, "$#,##0.00;($#,##0.00)")).toBe("($5.00)");
    expect(formatNumber(0, "#,##0;(#,##0);-")).toBe("-");
    expect(formatNumber(5, "0.00%")).toBe("500.00%");
    expect(formatNumber(1234567, "#,##0,K")).toBe("1,235K");
    expect(formatNumber(5551234567, "(###) ###-####")).toBe("(555) 123-4567");
  });
  it("dates", () => {
    const d = new Date(2024, 0, 5, 14, 3, 9);
    expect(formatDate(d, "d")).toBe("1/5/2024");
    expect(formatDate(d, "MM/dd/yyyy")).toBe("01/05/2024");
    expect(formatDate(d, "MMMM d, yyyy")).toBe("January 5, 2024");
    expect(formatDate(d, "hh:mm tt")).toBe("02:03 PM");
    expect(formatDate(d, "D")).toBe("Friday, January 5, 2024");
  });
});

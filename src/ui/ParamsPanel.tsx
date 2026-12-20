// Report parameter prompts (visible, non-CRM parameters only), like the
// parameter area of the SSRS viewer.

import { useEffect, useMemo, useRef, useState } from "react";
import type { ParamState, UserParamValues } from "../data/run";
import { toStr } from "../expr/values";

export function visibleParams(params: ParamState[]): ParamState[] {
  return params.filter((p) => !p.def.hidden && !/^CRM_/i.test(p.def.name) && p.def.prompt !== undefined && p.def.prompt !== "");
}

function dateInput(v: unknown): string {
  if (!(v instanceof Date) || isNaN(v.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())}`;
}

export function ParamsPanel({ params, onRun, busy }: { params: ParamState[]; onRun: (values: UserParamValues) => void; busy: boolean }) {
  const visible = useMemo(() => visibleParams(params), [params]);
  const [values, setValues] = useState<UserParamValues>({});
  useEffect(() => {
    const init: UserParamValues = {};
    for (const p of visible) init[p.def.name] = { value: p.value, isNull: p.isNull };
    setValues(init);
  }, [visible]);
  if (!visible.length) return null;

  const set = (name: string, v: { value: unknown; isNull?: boolean }) => setValues((s) => ({ ...s, [name]: v }));
  const missing = visible.filter((p) => {
    const v = values[p.def.name];
    if (!v) return true;
    if (v.isNull) return !p.def.nullable;
    if (p.def.multiValue) return !Array.isArray(v.value) || v.value.length === 0;
    if (v.value === null || v.value === undefined) return true;
    if (v.value === "" && !p.def.allowBlank && p.def.dataType === "String") return true;
    return false;
  });

  return (
    <form
      className="rv-params"
      onSubmit={(e) => {
        e.preventDefault();
        if (!missing.length) onRun(values);
      }}
    >
      <div className="rv-params-grid">
        {visible.map((p) => {
          const v = values[p.def.name] ?? { value: p.value, isNull: p.isNull };
          const id = `rvp-${p.def.name}`;
          return (
            <div className="rv-param" key={p.def.name}>
              <label htmlFor={id}>{p.def.prompt}</label>
              <div className="rv-param-input">
                <ParamInput id={id} p={p} v={v} onChange={(nv) => set(p.def.name, nv)} />
                {p.def.nullable && !p.def.multiValue && (
                  <label className="rv-null">
                    <input type="checkbox" checked={!!v.isNull} onChange={(e) => set(p.def.name, { value: v.value, isNull: e.target.checked })} /> NULL
                  </label>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <button type="submit" className="rv-btn rv-primary" disabled={busy || missing.length > 0} title={missing.length ? `Enter: ${missing.map((m) => m.def.prompt).join(", ")}` : undefined}>
        View Report
      </button>
    </form>
  );
}

function ParamInput({ id, p, v, onChange }: { id: string; p: ParamState; v: { value: unknown; isNull?: boolean }; onChange: (v: { value: unknown; isNull?: boolean }) => void }) {
  const disabled = !!v.isNull;
  const dt = p.def.dataType;
  if (p.validValues) {
    if (p.def.multiValue) return <MultiSelect id={id} options={p.validValues} value={Array.isArray(v.value) ? v.value : []} onChange={(vals) => onChange({ value: vals })} />;
    const idx = p.validValues.findIndex((o) => toStr(o.value) === toStr(v.value));
    return (
      <select id={id} disabled={disabled} value={idx < 0 ? "" : String(idx)} onChange={(e) => onChange({ value: e.target.value === "" ? null : p.validValues![Number(e.target.value)].value })}>
        <option value="">&lt;Select a value&gt;</option>
        {p.validValues.map((o, i) => (
          <option key={i} value={String(i)}>
            {o.label}
          </option>
        ))}
      </select>
    );
  }
  if (dt === "Boolean") {
    return (
      <span className="rv-bool" id={id}>
        <label>
          <input type="radio" disabled={disabled} checked={v.value === true} onChange={() => onChange({ value: true })} /> True
        </label>
        <label>
          <input type="radio" disabled={disabled} checked={v.value === false} onChange={() => onChange({ value: false })} /> False
        </label>
      </span>
    );
  }
  if (p.def.multiValue) {
    const text = Array.isArray(v.value) ? v.value.map((x) => (x instanceof Date ? dateInput(x) : toStr(x))).join("\n") : "";
    return (
      <textarea
        id={id}
        rows={3}
        value={text}
        placeholder="One value per line"
        onChange={(e) =>
          onChange({
            value: e.target.value
              .split(/\r?\n/)
              .map((s) => s.trim())
              .filter(Boolean)
              .map((s) => (dt === "DateTime" ? new Date(s) : dt === "Integer" || dt === "Float" ? Number(s) : s)),
          })
        }
      />
    );
  }
  if (dt === "DateTime") {
    return <input id={id} type="date" disabled={disabled} value={dateInput(v.value)} onChange={(e) => onChange({ value: e.target.value ? new Date(`${e.target.value}T00:00:00`) : null })} />;
  }
  if (dt === "Integer" || dt === "Float") {
    return (
      <input
        id={id}
        type="number"
        step={dt === "Integer" ? 1 : "any"}
        disabled={disabled}
        value={v.value === null || v.value === undefined ? "" : String(v.value)}
        onChange={(e) => onChange({ value: e.target.value === "" ? null : Number(e.target.value) })}
      />
    );
  }
  return <input id={id} type="text" disabled={disabled} value={toStr(v.value)} onChange={(e) => onChange({ value: e.target.value })} />;
}

function MultiSelect({ id, options, value, onChange }: { id: string; options: { value: unknown; label: string }[]; value: unknown[]; onChange: (v: unknown[]) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [open]);
  const selected = new Set(value.map(toStr));
  const summary = options.filter((o) => selected.has(toStr(o.value))).map((o) => o.label);
  const all = options.length > 0 && summary.length === options.length;
  return (
    <div className="rv-multi" ref={ref}>
      <button type="button" id={id} className="rv-multi-btn" onClick={() => setOpen((o) => !o)}>
        {summary.length ? (all ? "(All)" : summary.join(", ")) : "<Select values>"}
      </button>
      {open && (
        <div className="rv-multi-list">
          <label>
            <input type="checkbox" checked={all} onChange={(e) => onChange(e.target.checked ? options.map((o) => o.value) : [])} /> (Select All)
          </label>
          {options.map((o, i) => (
            <label key={i}>
              <input
                type="checkbox"
                checked={selected.has(toStr(o.value))}
                onChange={(e) => {
                  const next = e.target.checked ? [...value, o.value] : value.filter((x) => toStr(x) !== toStr(o.value));
                  onChange(next);
                }}
              />{" "}
              {o.label}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

import { useState } from "react";
import type { Engine, TableInfo } from "../hooks/useDatabases";
import { useT } from "../i18n";
import { askConfirm } from "./confirm";
import { Dialog } from "./Overlay";
import { isLocked, isText, type Column, type Row } from "./rowSql";

// 新增或编辑一行。draft 里只有动过的列：新增时没填的交给数据库默认值，编辑时只更新改过的
export default function DbRowEdit({ engine, info, row, busy, error, onClose, onSave }: {
  engine: Engine;
  info: TableInfo;
  row: Row | null; // null 是新增
  busy: boolean;
  error: string;
  onClose: () => void;
  onSave: (values: Row) => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState<Row>({});
  // 清空数字、日期这类输入框，意思是「没有值」，不是空字符串
  const clean = (c: Column, v: string | null) => (v === "" && !isText(c) ? null : v);
  const values: Row = {};
  for (const c of info.columns) {
    if (!(c.name in draft)) continue;
    const v = clean(c, draft[c.name]);
    if (row ? v !== row[c.name] : !(v === null && draft[c.name] === "")) values[c.name] = v;
  }
  const dirty = Object.keys(values).length > 0;
  const ready = !busy && (dirty || !row);
  const set = (name: string, v: string | null) => setDraft((d) => ({ ...d, [name]: v }));
  const unset = (name: string) => setDraft((d) => Object.fromEntries(Object.entries(d).filter(([k]) => k !== name)));
  const close = async () => {
    if (busy) return;
    if (dirty && !(await askConfirm({ title: t("db.row.discardTitle"), action: t("db.row.discard"), danger: true }))) return;
    onClose();
  };
  const firstOpen = info.columns.find((c) => !isLocked(engine, c) && !(c.primary && (row || c.default)))?.name;

  return (
    <Dialog
      title={t(row ? "db.row.edit" : "db.row.add")}
      icon="table"
      onClose={close}
      actions={
        <>
          <span className="db-create-hint" role="status">{row && !dirty ? t("db.row.unchanged") : ""}</span>
          <button disabled={busy} onClick={close}>{t("update.cancel")}</button>
          <button className="rf-primary" disabled={!ready} onClick={() => onSave(values)}>{t(busy ? "db.row.saving" : "db.querySave")}</button>
        </>
      }
    >
      <form
        className="db-row-edit"
        onKeyDown={(e) => {
          if (e.key === "Enter" && e.ctrlKey && ready) onSave(values);
        }}
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) onSave(values);
        }}
      >
        {info.columns.filter((c) => !row || c.name in row).map((c) => {
          const locked = isLocked(engine, c);
          const now = c.name in draft ? draft[c.name] : (row?.[c.name] ?? (row ? null : ""));
          const isNull = now === null;
          const hint = isNull ? "NULL"
            : c.generated || /auto_increment|^GENERATED|^nextval/i.test(c.default ?? "") ? t("db.row.auto")
            : !row && !(c.name in draft) ? (c.default !== null ? t("db.row.default", { value: c.default }) : c.nullable ? "NULL" : t("db.row.required"))
            : "";
          const field = {
            className: "fi",
            "aria-label": c.name,
            "data-autofocus": c.name === firstOpen || undefined,
            value: now ?? "",
            placeholder: hint,
            disabled: locked || busy,
            spellCheck: false,
            onChange: (e: { target: { value: string } }) => set(c.name, e.target.value),
          };
          return (
            <div key={c.name} className="db-row-field">
              <div className="db-row-name">
                <span title={c.name}>{c.name}</span>
                <small title={c.comment || c.kind}>{c.kind}{c.primary && <span className="db-chip key">{t("db.primary")}</span>}</small>
              </div>
              {/* 单行输入框会吞掉换行 */}
              {/text|json|xml|clob/i.test(c.kind) || (now ?? "").includes("\n") ? <textarea rows={Math.min(6, (now ?? "").split("\n").length)} {...field} /> : <input {...field} />}
              {c.nullable && !locked ? (
                <button type="button" className="db-null" aria-pressed={isNull} aria-label={c.name + " NULL"} disabled={busy} onClick={() => (isNull && c.name in draft ? unset(c.name) : isNull ? set(c.name, "") : set(c.name, null))}>NULL</button>
              ) : <span />}
            </div>
          );
        })}
        {error && <p role="alert">{error}</p>}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

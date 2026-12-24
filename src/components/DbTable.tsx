import { useCallback, useEffect, useState } from "react";
import type { Engine, TableInfo } from "../hooks/useDatabases";
import { useLang } from "../i18n";
import DbRows from "./DbRows";
import Icon, { BraceMark } from "./Icon";
import { dbError } from "./dbSql";

const TABS = ["data", "columns", "ddl"] as const;

// 单张表：数据、结构、DDL
export default function DbTable({ engine, schema, name, view, label, production, writable, onToggleWritable, onCount, call, onQuery, onClose }: {
  engine: Engine;
  schema: string;
  name: string;
  view: boolean;
  label: string;
  production: boolean;
  writable: boolean;
  onToggleWritable: () => void;
  onCount: (schema: string, name: string, rows: number) => void;
  call: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
  onQuery: (sql: string) => void;
  onClose: () => void;
}) {
  const { t } = useLang();
  const [tab, setTab] = useState<(typeof TABS)[number]>("data");
  const [info, setInfo] = useState<TableInfo | null>(null);
  const [error, setError] = useState("");
  const count = useCallback((n: number) => onCount(schema, name, n), [onCount, schema, name]);

  useEffect(() => {
    let live = true;
    call<TableInfo>("db_table", { schema, name })
      .then((x) => live && setInfo(x))
      .catch((e) => live && setError(dbError(e, t)));
    return () => {
      live = false;
    };
  }, [call, schema, name, t]);

  const dash = <span className="db-dash">—</span>;
  return (
    <div className="db-table">
      <div className="ws-bar">
        <Icon name="table" size={16} className="db-violet" />
        <h1 className="mono" title={schema + "." + name}>{name}</h1>
        <div className="db-tabs" role="group" aria-label={name}>
          {TABS.map((x) => (
            <button key={x} className="plain" aria-pressed={tab === x} onClick={() => setTab(x)}>
              <BraceMark side="left" />
              {t("db.tab." + x)}
              <BraceMark side="right" />
            </button>
          ))}
        </div>
        <span className="ws-gap" />
        <span className={"db-mode" + (writable ? " on" : "")}>{writable ? t("db.writable") : t("db.readOnlyChip")}</span>
        <button className={"toggle" + (writable ? " on" : "")} aria-pressed={writable} aria-label={t("db.allowWrite")} title={t("db.allowWrite")} onClick={onToggleWritable}>
          <span className="toggle-knob" />
        </button>
        <button disabled={!info} onClick={() => info && onQuery(info.select + "\nLIMIT 100")}>{t("db.queryTable")}</button>
        <button className="sidebar-actions" title={t("db.backToQuery")} aria-label={t("db.backToQuery")} onClick={onClose}><Icon name="x" size={14} /></button>
      </div>
      {error ? <pre className="db-error" role="alert">{error}</pre>
        : !info ? <div className="db-blank">{t("db.loading")}</div>
        : tab === "data" ? <DbRows engine={engine} info={info} view={view} name={name} label={label} production={production} writable={writable} onCount={count} call={call} />
        : tab === "ddl" ? <pre className="db-ddl" tabIndex={0}>{info.ddl}</pre>
        : (
          <div className="db-schema">
            <h2>{t("db.columns")} <small>{info.columns.length}</small></h2>
            <div className="db-sheet">
              <table aria-label={t("db.columns")}>
                <thead><tr>{["name", "type", "nullable", "default", "comment"].map((k) => <th key={k} scope="col">{t("db.col." + k)}</th>)}</tr></thead>
                <tbody>
                  {info.columns.map((c) => (
                    <tr key={c.name}>
                      <th scope="row">
                        {c.name}
                        {c.primary && <span className="db-chip key">{t("db.primary")}</span>}
                        {c.references && <span className="db-chip">{t("db.foreign")}</span>}
                      </th>
                      <td>{c.kind || dash}</td>
                      <td>{t(c.nullable ? "db.yes" : "db.no")}</td>
                      <td>{c.default ?? dash}</td>
                      <td className="text">
                        {c.references && <span className="mono db-ref">→ {c.references} </span>}
                        {c.comment}
                        {!c.references && !c.comment && dash}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <h2>{t("db.indexes")} <small>{info.indexes.length}</small></h2>
            {info.indexes.length === 0 ? <p>{t("db.noIndexes")}</p> : (
              <div className="db-sheet">
                <table aria-label={t("db.indexes")}>
                  <thead><tr>{["name", "columns", "unique", "method"].map((k) => <th key={k} scope="col">{t("db.col." + k)}</th>)}</tr></thead>
                  <tbody>
                    {info.indexes.map((i) => (
                      <tr key={i.name}>
                        <th scope="row">{i.name}</th>
                        <td>{i.columns}</td>
                        <td>{t(i.unique ? "db.yes" : "db.no")}</td>
                        <td>{i.method}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
    </div>
  );
}

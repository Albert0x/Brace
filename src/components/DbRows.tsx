import { useEffect, useState } from "react";
import type { Engine, Grid, RunResult, TableInfo } from "../hooks/useDatabases";
import { useT } from "../i18n";
import DbGrid from "./DbGrid";
import DbRowEdit from "./DbRowEdit";
import DbWrite, { type Pending } from "./DbWrite";
import Icon from "./Icon";
import { dbError } from "./dbSql";
import { deleteSql, hasKey, insertSql, PAGE, pageSql, updateSql, type Filter, type FilterOp, type Row } from "./rowSql";

const OPS: FilterOp[] = ["contains", "equals", "null"];

// 表的数据页：筛选、翻页、增删改。
// 改哪一行只认主键，写之前后端先数一遍，对不上行数就不提交
export default function DbRows({ engine, info, view, name, label, production, writable, onCount, call }: {
  engine: Engine;
  info: TableInfo;
  view: boolean;
  name: string;
  label: string;
  production: boolean;
  writable: boolean;
  onCount?: (rows: number) => void; // 没有筛选又翻到最后一页时，总行数就知道了
  call: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
}) {
  const t = useT();
  const [form, setForm] = useState<Filter>({ column: "", op: "contains", value: "" });
  const [query, setQuery] = useState({ filter: form, page: 0, version: 0 });
  const [loaded, setLoaded] = useState<{ query: typeof query | null; grid: Grid | null; error: string }>({ query: null, grid: null, error: "" });
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [editing, setEditing] = useState<{ row: Row | null } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let live = true;
    const done = (grid: Grid | null, error: string) => {
      if (!live) return;
      setLoaded({ query, grid, error });
      setPicked(new Set());
    };
    call<RunResult>("db_run", { sql: pageSql(engine, info, query.filter, query.page) })
      .then((r) => {
        if (r.type !== "rows") return;
        done(r.grid, "");
        const n = r.grid.rows.length;
        const all = query.filter.op !== "null" && !query.filter.value;
        if (live && all && !r.grid.truncated && n <= PAGE && (n || !query.page)) onCount?.(query.page * PAGE + n);
      })
      .catch((e) => done(null, dbError(e, t)));
    return () => {
      live = false;
    };
  }, [call, engine, info, query, onCount, t]);

  const loading = loaded.query !== query;
  const more = (loaded.grid?.rows.length ?? 0) > PAGE;
  const grid = loaded.grid && { ...loaded.grid, rows: loaded.grid.rows.slice(0, PAGE) };
  const keyed = !view && hasKey(info);
  const locked = !writable || loading || busy;
  const go = (page: number) => setQuery((q) => ({ ...q, page, version: q.version + 1 }));
  const search = (filter: Filter) => {
    setForm(filter);
    setNotice("");
    setQuery((q) => ({ filter, page: 0, version: q.version + 1 }));
  };
  const rowAt = (i: number): Row => Object.fromEntries(grid!.columns.map((c, n) => [c.name, grid!.rows[i][n]]));

  const write = async (p: Pending, typed: string) => {
    const w = await call<{ affected: number | null; ms: number }>("db_write", { sql: p.sql, expected: p.count, name: typed });
    setPending(null);
    setEditing(null);
    setNotice(t("db.affected", { n: w.affected ?? 0, ms: w.ms }));
    // 整页都删掉了就退回上一页，不然会停在一张空表上
    const emptied = p.verb === "DELETE" && w.affected === grid?.rows.length;
    go(emptied ? Math.max(0, query.page - 1) : query.page);
  };
  const guarded = async (work: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await work();
    } catch (e) {
      setPending(null);
      setError(dbError(e, t));
    } finally {
      setBusy(false);
    }
  };
  // rows 是这次应该动到的行数；新增没法预先数，传 null
  const submit = (sql: string, rows: number | null, ask: boolean) =>
    guarded(async () => {
      const r = await call<RunResult>("db_run", { sql });
      if (r.type !== "confirm") return;
      if (rows !== null && r.count !== rows) throw t("db.row.gone");
      // 编辑窗口里点「保存」就算确认了；删除和生产库还要再确认一次
      if (ask || production) setPending(r);
      else await write(r, "");
    });
  const save = (values: Row) => {
    const row = editing!.row;
    return row ? submit(updateSql(engine, info, row, values), 1, false) : submit(insertSql(engine, info, values), null, false);
  };
  const open = (row: Row | null) => {
    setError("");
    setNotice("");
    setEditing({ row });
  };

  const chosen = [...picked].sort((a, b) => a - b);
  const tip = !writable ? t("db.row.needWritable") : undefined;
  return (
    <>
      <div className="db-rows-bar">
        <form
          className="db-filter"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            search(form);
          }}
        >
          <select className="fi" aria-label={t("db.row.filterColumn")} value={form.column} onChange={(e) => setForm({ ...form, column: e.target.value, op: !e.target.value && form.op === "equals" ? "contains" : form.op })}>
            <option value="">{t("db.row.anyColumn")}</option>
            {info.columns.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
          </select>
          <select className="fi" aria-label={t("db.row.filterOp")} value={form.op} onChange={(e) => setForm({ ...form, op: e.target.value as FilterOp })}>
            {OPS.filter((o) => o !== "equals" || form.column).map((o) => <option key={o} value={o}>{t("db.row.op." + o)}</option>)}
          </select>
          {form.op !== "null" && <input className="fi" aria-label={t("db.row.filterValue")} placeholder={t("db.row.filterValue")} value={form.value} spellCheck={false} onChange={(e) => setForm({ ...form, value: e.target.value })} />}
          <button type="submit">{t("db.row.filter")}</button>
          {(query.filter.value || query.filter.op === "null") && <button type="button" className="ghost" onClick={() => search({ column: "", op: "contains", value: "" })}>{t("db.row.clear")}</button>}
        </form>
        <div className="db-row-actions">
          {!view && <button title={tip} disabled={locked} onClick={() => open(null)}><Icon name="plus" size={13} /> {t("db.row.add")}</button>}
        {keyed && (
          <>
            <button title={tip} disabled={locked || chosen.length !== 1} onClick={() => open(rowAt(chosen[0]))}>{t("db.row.editShort")}</button>
            <button title={tip} className="rf-danger" disabled={locked || !chosen.length} onClick={() => submit(deleteSql(engine, info, chosen.map(rowAt)), chosen.length, true)}>
              {chosen.length ? t("db.row.deleteN", { n: chosen.length }) : t("db.row.delete")}
            </button>
          </>
        )}
        </div>
      </div>
      {!view && !keyed && <p className="db-more">{t("db.row.noKey")}</p>}
      {error && !editing && <pre className="db-rows-error" role="alert">{error}</pre>}
      {loaded.error ? <pre className="db-error" role="alert">{loaded.error}</pre>
        : !grid ? <div className="db-blank">{t("db.loading")}</div>
        : (
          <DbGrid
            key={query.version}
            grid={grid}
            label={name}
            start={(loaded.query?.page ?? 0) * PAGE}
            picked={keyed ? picked : undefined}
            onPick={setPicked}
            onOpen={keyed && !locked ? (i) => open(rowAt(i)) : undefined}
          />
        )}
      <div className="db-pager">
        <span role="status">{loading ? t("db.loading") : notice}</span>
        <span className="ws-gap" />
        <button disabled={loading || query.page === 0} onClick={() => go(query.page - 1)}>{t("db.row.prev")}</button>
        <span>{t("db.row.page", { n: query.page + 1 })}</span>
        <button disabled={loading || !more} onClick={() => go(query.page + 1)}>{t("db.row.next")}</button>
        <button className="sidebar-actions" disabled={loading} title={t("db.refresh")} aria-label={t("db.row.reload")} onClick={() => go(query.page)}><Icon name="refresh" size={14} /></button>
      </div>
      {editing && <DbRowEdit engine={engine} info={info} row={editing.row} busy={busy} error={error} onClose={() => setEditing(null)} onSave={save} />}
      {pending && <DbWrite pending={pending} label={label} production={production} onCancel={() => setPending(null)} onConfirm={(typed) => guarded(() => write(pending, typed))} />}
    </>
  );
}

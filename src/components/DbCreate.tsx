import { useId, useState } from "react";
import type { Engine } from "../hooks/useDatabases";
import { useT } from "../i18n";
import Icon from "./Icon";
import { Dialog } from "./Overlay";
import { databaseSql, emptyColumn, tableProblem, tableSql, TYPES, type ColumnDraft, type TableDraft } from "./tableDraft";

interface Actions {
  writable: boolean;
  onAllowWrites: () => void;
  onClose: () => void;
  onInsert: (sql: string) => void;
  onCreate: (sql: string) => Promise<string>; // 返回错误文字，空串表示成功
}

// 表单里已经能看到完整的 SQL，点「创建」就算确认过了，不再弹一次框。
// 生产库例外：外面仍会要求输入连接名
function useCreate({ onCreate }: Actions) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const create = async (sql: string) => {
    if (busy) return;
    setBusy(true);
    setError("");
    setError(await onCreate(sql));
    setBusy(false);
  };
  return { busy, error, create };
}

function Footer({ actions: a, sql, problem, busy, create }: {
  actions: Actions;
  sql: string;
  problem: string;
  busy: boolean;
  create: (sql: string) => void;
}) {
  const t = useT();
  return (
    <>
      <span className="db-create-hint" role="status">{problem || (a.writable ? "" : t("db.create.readOnly"))}</span>
      {!a.writable && !problem && <button onClick={a.onAllowWrites}>{t("db.allowWrite")}</button>}
      <button onClick={a.onClose}>{t("update.cancel")}</button>
      <button disabled={!!problem || busy} onClick={() => a.onInsert(sql)}>{t("db.create.insert")}</button>
      <button className="rf-primary" disabled={!!problem || busy || !a.writable} onClick={() => create(sql)}>{t(busy ? "db.create.busy" : "db.create.do")}</button>
    </>
  );
}

// 新建表。草稿由外面保管：误点遮罩关掉了，再打开还在
export function DbCreateTable({ engine, schemas, draft, onDraft, ...actions }: Actions & {
  engine: Engine;
  schemas: string[];
  draft: TableDraft;
  onDraft: (d: TableDraft) => void;
}) {
  const t = useT();
  const list = useId();
  const problem = tableProblem(draft);
  const sql = problem ? "" : tableSql(engine, draft);
  const { busy, error, create } = useCreate(actions);
  const set = (id: string, fields: Partial<ColumnDraft>) =>
    onDraft({ ...draft, columns: draft.columns.map((c) => (c.id === id ? { ...c, ...fields } : c)) });
  return (
    <Dialog
      title={t("db.create.table")}
      icon="table"
      onClose={actions.onClose}
      actions={<Footer actions={actions} sql={sql} problem={problem && t(problem)} busy={busy} create={create} />}
    >
      <div className="db-create">
        <div className="db-create-head">
          {schemas.length > 1 && (
            <label>
              {t(engine === "mysql" ? "db.database" : "db.create.schema")}
              <select className="fi" value={draft.schema} onChange={(e) => onDraft({ ...draft, schema: e.target.value })}>
                {schemas.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
          )}
          <label>
            {t("db.create.tableName")}
            <input className="fi" data-autofocus value={draft.name} spellCheck={false} onChange={(e) => onDraft({ ...draft, name: e.target.value })} />
          </label>
        </div>
        <datalist id={list}>{TYPES[engine].map((x) => <option key={x} value={x} />)}</datalist>
        <div className="db-create-cols">
          <table>
            <thead>
              <tr>
                <th>{t("db.col.name")}</th>
                <th>{t("db.col.type")}</th>
                <th>{t("db.col.default")}</th>
                <th className="tick">{t("db.col.nullable")}</th>
                <th className="tick">{t("db.primary")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {draft.columns.map((c, i) => {
                const label = (key: string) => `${t(key)} ${i + 1}`;
                return (
                  <tr key={c.id}>
                    <td><input className="fi" aria-label={label("db.col.name")} value={c.name} spellCheck={false} onChange={(e) => set(c.id, { name: e.target.value })} /></td>
                    <td><input className="fi" aria-label={label("db.col.type")} value={c.type} list={list} title={c.type} spellCheck={false} onChange={(e) => set(c.id, { type: e.target.value })} /></td>
                    <td><input className="fi" aria-label={label("db.col.default")} value={c.fallback} spellCheck={false} onChange={(e) => set(c.id, { fallback: e.target.value })} /></td>
                    {/* 主键不能为空 */}
                    <td className="tick"><input type="checkbox" aria-label={label("db.col.nullable")} checked={c.nullable && !c.primary} disabled={c.primary} onChange={(e) => set(c.id, { nullable: e.target.checked })} /></td>
                    <td className="tick"><input type="checkbox" aria-label={label("db.primary")} checked={c.primary} onChange={(e) => set(c.id, { primary: e.target.checked })} /></td>
                    <td>
                      <button className="sidebar-actions" title={t("db.create.removeColumn")} aria-label={label("db.create.removeColumn")} disabled={draft.columns.length === 1}
                        onClick={() => onDraft({ ...draft, columns: draft.columns.filter((x) => x.id !== c.id) })}>
                        <Icon name="trash" size={14} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <button onClick={() => onDraft({ ...draft, columns: [...draft.columns, emptyColumn(engine)] })}><Icon name="plus" size={13} /> {t("db.create.addColumn")}</button>
        <pre className="db-create-sql" tabIndex={0} aria-label="SQL">{sql || t("db.create.preview")}</pre>
        {error && <p role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}

// 新建数据库。这个连接固定看某一个库时，建好了也不会出现在左边，要提前说
export function DbCreateDatabase({ engine, scoped, ...actions }: Actions & {
  engine: Engine;
  scoped: boolean;
}) {
  const t = useT();
  const [name, setName] = useState("");
  const sql = name.trim() ? databaseSql(engine, name) : "";
  const { busy, error, create } = useCreate(actions);
  return (
    <Dialog
      title={t("db.create.database")}
      icon="database"
      onClose={actions.onClose}
      actions={<Footer actions={actions} sql={sql} problem={sql ? "" : t("db.create.needDatabase")} busy={busy} create={create} />}
    >
      <div className="db-create">
        <label>
          {t("db.create.databaseName")}
          <input className="fi" data-autofocus value={name} spellCheck={false} onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && sql && actions.writable && void create(sql)} />
        </label>
        {sql && <pre className="db-create-sql" tabIndex={0} aria-label="SQL">{sql}</pre>}
        {error && <p role="alert">{error}</p>}
        {scoped && <p>{t("db.create.scoped")}</p>}
      </div>
    </Dialog>
  );
}

import { useState } from "react";
import type { Catalog, DbObject } from "../hooks/useDatabases";
import { useLang } from "../i18n";
import EnvChip from "./EnvChip";
import Icon, { BraceMark } from "./Icon";
import { Menu, MenuItem } from "./Overlay";

const MAX = 300;

// 表列表。行数是数据库自己的估算，不为了显示它去逐表 count。
// 估算会滞后，刚写进去的行还算不到，所以估成 0 的不显示
export default function DbTree({ name, version, env, catalog, error, home, selected, connected, onSelect, onRefresh, onConnections, onNewTable, onNewDatabase }: {
  name: string;
  version: string;
  env: string;
  catalog: Catalog | null;
  error: string;
  home: string; // 当前 schema，默认展开
  selected: { schema: string; name: string } | null;
  connected: boolean;
  onSelect: (o: DbObject) => void;
  onRefresh: () => void;
  onConnections: () => void;
  onNewTable: () => void;
  onNewDatabase?: () => void; // SQLite 一个文件就是一个库，没有这一项
}) {
  const { t, lang } = useLang();
  const [query, setQuery] = useState("");
  const [menu, setMenu] = useState(false);
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const q = query.trim().toLowerCase();
  const list = (catalog?.objects ?? []).filter((o) => o.name.toLowerCase().includes(q));
  const schemas = [...new Set([...(q ? [] : (catalog?.schemas ?? [])), ...list.map((o) => o.schema)])].sort((a, b) => Number(b === home) - Number(a === home));
  const isOpen = (key: string, normal: boolean) => (q ? true : (toggled[key] ?? normal));

  const group = (key: string, label: string, count: number, normal: boolean, depth: number) => {
    const open = isOpen(key, normal);
    return (
      <button className="tree-item db-group" style={{ paddingLeft: 8 + depth * 14 }} aria-expanded={open} onClick={() => setToggled((m) => ({ ...m, [key]: !open }))}>
        <Icon name={open ? "chevronDown" : "chevronRight"} size={12} />
        <span className="tree-name">{label}</span>
        <span className="db-count">{count}</span>
      </button>
    );
  };
  const rows = (items: DbObject[]) => (
    <>
      {items.slice(0, MAX).map((o) => {
        const on = selected?.schema === o.schema && selected.name === o.name;
        return (
          <button key={o.name} className={"tree-item db-object" + (on ? " selected" : "")} aria-pressed={on} title={o.name} onClick={() => onSelect(o)}>
            {on && <BraceMark side="left" />}
            <Icon name={o.view ? "eye" : "table"} size={14} />
            <span className="tree-name">{o.name}</span>
            {o.rows !== null && (o.exact || o.rows > 0) && <span className="db-count" title={o.exact ? undefined : t("db.estimated")}>{o.rows.toLocaleString(lang)}</span>}
            {on && <BraceMark side="right" />}
          </button>
        );
      })}
      {items.length > MAX && <p className="db-more">{t("db.moreTables", { n: items.length - MAX })}</p>}
    </>
  );

  return (
    <div className="db-tree ctl">
      <div className="sidebar-head">
        <span>{t("db.title")}</span>
        <div className="db-new">
          <button className="sidebar-actions" disabled={!catalog} aria-haspopup="menu" aria-expanded={menu} title={t("db.create")} aria-label={t("db.create")} onClick={() => setMenu(!menu)}><Icon name="plus" size={15} /></button>
          {menu && catalog && (
            <Menu label={t("db.create")} onClose={() => setMenu(false)}>
              <MenuItem icon="table" onSelect={() => { setMenu(false); onNewTable(); }}>{t("db.create.table")}</MenuItem>
              {onNewDatabase && <MenuItem icon="database" onSelect={() => { setMenu(false); onNewDatabase(); }}>{t("db.create.database")}</MenuItem>}
            </Menu>
          )}
        </div>
        <button className="sidebar-actions" disabled={!connected} title={t("db.refresh")} aria-label={t("db.refresh")} onClick={onRefresh}><Icon name="refresh" size={14} /></button>
      </div>
      <button className="db-card plain" title={t("db.list")} onClick={onConnections}>
        <Icon name="database" size={17} />
        <span className="host-text"><strong>{name}</strong><span>{version}</span></span>
        <EnvChip env={env} />
      </button>
      {connected && (
        <div className="hist-bar">
          <label className="search-box">
            <Icon name="search" size={14} />
            <input value={query} placeholder={t("db.filter")} aria-label={t("db.filter")} onChange={(e) => setQuery(e.target.value)} />
          </label>
        </div>
      )}
      <div className="db-list">
        {error ? <div className="git-empty" role="alert">{error}</div>
          : !connected ? <div className="git-empty">{t("db.treeOffline")}</div>
          : !catalog ? <div className="git-empty">{t("db.loading")}</div>
          : !list.length && (q || schemas.length < 2) ? (
            <div className="git-empty">
              <p>{t(q ? "db.noTableMatch" : "db.noTables")}</p>
              {!q && <button onClick={onNewTable}>{t("db.create.table")}</button>}
            </div>
          )
          : schemas.map((s) => {
              const mine = list.filter((o) => o.schema === s);
              const tables = mine.filter((o) => !o.view);
              const views = mine.filter((o) => o.view);
              const normal = s === home || schemas.length === 1;
              return (
                <div key={s}>
                  {group(s, s, tables.length, normal, 0)}
                  {isOpen(s, normal) && (
                    <>
                      {mine.length === 0 && <p className="db-more">{t("db.noTables")}</p>}
                      {rows(tables)}
                      {views.length > 0 && group(s + "\0views", t("db.views"), views.length, false, 1)}
                      {views.length > 0 && isOpen(s + "\0views", false) && rows(views)}
                    </>
                  )}
                </div>
              );
            })}
      </div>
    </div>
  );
}

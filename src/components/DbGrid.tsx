import { useState } from "react";
import type { Grid } from "../hooks/useDatabases";
import { useT } from "../i18n";
import { Dialog } from "./Overlay";

const PAGE = 200;
const CELL = 300;

// 结果表格。行数再多也先画一页，点「再显示」才往下加，几千行一次画出来会卡
export default function DbGrid({ grid, label, start = 0, picked, onPick, onOpen }: {
  grid: Grid;
  label: string;
  start?: number; // 第一行的序号，翻页时用
  picked?: Set<number>; // 给了就能勾选行
  onPick?: (next: Set<number>) => void;
  onOpen?: (row: number) => void; // 给了的话双击是打开这一行，否则是看单元格全文
}) {
  const t = useT();
  const [shown, setShown] = useState(PAGE);
  const [cell, setCell] = useState<{ column: string; value: string } | null>(null);
  const pick = (rows: number[], on: boolean) => {
    const next = new Set(picked);
    for (const r of rows) if (on) next.add(r); else next.delete(r);
    onPick?.(next);
  };
  const all = grid.rows.map((_, i) => i);
  return (
    <div className="db-grid" tabIndex={0} role="region" aria-label={label}>
      <table>
        <thead>
          <tr>
            <th scope="col" className="n">#</th>
            {picked && <th className="pick"><input type="checkbox" aria-label={t("db.row.pickAll")} checked={all.length > 0 && picked.size === all.length} onChange={(e) => pick(all, e.target.checked)} /></th>}
            {grid.columns.map((c, i) => <th key={i} scope="col" className={c.numeric ? "num" : ""}>{c.name}</th>)}
          </tr>
        </thead>
        <tbody>
          {grid.rows.slice(0, shown).map((row, r) => (
            <tr key={r} className={picked?.has(r) ? "picked" : undefined}>
              <td className="n">{start + r + 1}</td>
              {picked && <td className="pick"><input type="checkbox" aria-label={t("db.row.pick", { n: start + r + 1 })} checked={picked.has(r)} onChange={(e) => pick([r], e.target.checked)} /></td>}
              {row.map((v, i) => (
                <td
                  key={i}
                  className={(grid.columns[i]?.numeric ? "num" : "") + (v === null ? " null" : "")}
                  title={onOpen ? t("db.row.openTip") : v !== null && v.length > 40 ? t("db.cellTip") : undefined}
                  onDoubleClick={() => onOpen ? onOpen(r) : v !== null && setCell({ column: grid.columns[i].name, value: v })}
                >
                  {v === null ? "NULL" : v.length > CELL ? v.slice(0, CELL) + "…" : v}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {grid.rows.length === 0 && <p>{t("db.noRows")}</p>}
      {grid.rows.length > shown && (
        <button onClick={() => setShown((n) => n + PAGE)}>{t("db.showMore", { n: Math.min(PAGE, grid.rows.length - shown) })}</button>
      )}
      {cell && (
        <Dialog
          title={cell.column}
          icon="table"
          onClose={() => setCell(null)}
          actions={
            <>
              <button onClick={() => navigator.clipboard.writeText(cell.value).catch(console.warn)}>{t("db.copy")}</button>
              <button className="rf-primary" data-autofocus onClick={() => setCell(null)}>{t("git.close")}</button>
            </>
          }
        >
          <pre className="db-cell">{cell.value}</pre>
        </Dialog>
      )}
    </div>
  );
}

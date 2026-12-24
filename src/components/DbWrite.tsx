import { useState } from "react";
import type { RunResult } from "../hooks/useDatabases";
import { useT } from "../i18n";
import EnvChip from "./EnvChip";
import { Dialog } from "./Overlay";

export type Pending = Extract<RunResult, { type: "confirm" }>;

// 写操作确认。生产库要照着输入连接名，后端还会再核对一遍
export default function DbWrite({ pending: p, label, production, onCancel, onConfirm }: {
  pending: Pending;
  label: string;
  production: boolean;
  onCancel: () => void;
  onConfirm: (typed: string) => void;
}) {
  const t = useT();
  const [typed, setTyped] = useState("");
  const verb = p.verb === "UPDATE" ? "update" : p.verb === "DELETE" ? "delete" : "";
  const action = p.count !== null && verb ? t("db.write." + verb, { n: p.count }) : t("db.write.run", { verb: p.verb });
  const ok = !production || typed.trim() === label;
  const submit = () => ok && onConfirm(typed);
  return (
    <Dialog
      title={t(production ? "db.write.titleProd" : "db.write.title", { action, name: label })}
      icon="alert"
      danger
      role="alertdialog"
      onClose={onCancel}
      actions={
        <>
          <button data-autofocus={!production || undefined} onClick={onCancel}>{t("update.cancel")}</button>
          <button className="rf-danger" disabled={!ok} onClick={submit}>{action}</button>
        </>
      }
    >
      <div className="db-write">
        {production && <EnvChip env="production" />}
        {p.wholeTable && <p className="warn">{t("db.write.whole")}</p>}
        <p>{t(!p.reversible ? "db.write.irreversible" : p.count !== null ? "db.write.counted" : "db.write.uncounted")}</p>
        <pre tabIndex={0}>{p.sql}</pre>
        {production && (
          <label>
            {t("db.write.type", { name: label })}
            <input
              className="fi"
              data-autofocus
              value={typed}
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && submit()}
            />
          </label>
        )}
      </div>
    </Dialog>
  );
}

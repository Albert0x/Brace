import { useMemo, type RefObject } from "react";
import type { Engine } from "../hooks/useDatabases";
import { tokenize } from "./dbSql";

// 透明的 textarea 叠在高亮层上：输入法、撤销、选择都是浏览器原生的，不必为一个 SQL 框引整个编辑器。
// 两层的字体、行高、边距必须完全一致，样式在 db.css 的 .sql-code 里一起写
export default function SqlEditor({
  value,
  engine,
  label,
  placeholder,
  inputRef,
  onChange,
  onRun,
}: {
  value: string;
  engine: Engine;
  label: string;
  placeholder: string;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onChange: (v: string) => void;
  onRun: () => void;
}) {
  // 粘进来一份很大的脚本时放弃高亮，保证打字不卡
  const tokens = useMemo(() => (value.length > 60000 ? null : tokenize(value, engine)), [value, engine]);
  const lines = value.split("\n").length;
  return (
    <div className="sql-editor">
      <div className="sql-lines" aria-hidden="true">{Array.from({ length: lines }, (_, i) => i + 1).join("\n")}</div>
      <div className="sql-body">
        <pre className="sql-code" aria-hidden="true">
          {tokens ? tokens.map((t) => (t.kind === "space" || t.kind === "punct" || t.kind === "word" ? t.text : <span key={t.start} className={t.kind}>{t.text}</span>)) : value}
          {"\n"}
        </pre>
        <textarea
          ref={inputRef}
          className="sql-code"
          value={value}
          aria-label={label}
          placeholder={placeholder}
          spellCheck={false}
          autoCapitalize="off"
          wrap="off"
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && e.ctrlKey) {
              e.preventDefault();
              onRun();
            } else if (e.key === "Tab" && !e.ctrlKey && !e.shiftKey) {
              e.preventDefault();
              // 走浏览器的插入命令，Ctrl+Z 才撤得回来
              document.execCommand("insertText", false, "  ");
            }
          }}
        />
      </div>
    </div>
  );
}

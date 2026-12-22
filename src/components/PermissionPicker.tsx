// 文件权限选择：常用预设 + 所有者/组/其他 × 读/写/执行 勾选，代替手填八进制。
// value 始终是三位八进制字符串（如 "644"），和 chmod 参数一一对应；旁边只读显示数字给熟手对照。

const BITS = [4, 2, 1] as const;

const PRESETS = [
  { mode: "644", zh: "普通文件（所有人可读，自己可写）", en: "Regular file (readable by all, you write)" },
  { mode: "755", zh: "可执行文件 / 目录（所有人可读可进入）", en: "Executable / folder (all can read and enter)" },
  { mode: "600", zh: "私密文件（仅自己读写）", en: "Private file (only you)" },
  { mode: "700", zh: "私密目录 / 脚本（仅自己）", en: "Private folder / script (only you)" },
];

export default function PermissionPicker({ value, onChange, zh }: {
  value: string; onChange: (mode: string) => void; zh: boolean;
}) {
  const digits = /^[0-7]{3}$/.test(value) ? value.split("").map(Number) : [0, 0, 0];
  const who = zh ? ["所有者", "组", "其他人"] : ["Owner", "Group", "Others"];
  const bitNames = zh ? ["读", "写", "执行"] : ["Read", "Write", "Run"];
  const toggle = (row: number, bit: number) =>
    onChange(digits.map((d, i) => (i === row ? d ^ bit : d)).join(""));
  const preset = PRESETS.some((p) => p.mode === value) ? value : "";
  return (
    <div className="perm-picker">
      <select
        aria-label={zh ? "常用权限" : "Common permissions"}
        value={preset}
        onChange={(e) => e.target.value && onChange(e.target.value)}
      >
        <option value="">{zh ? "自定义" : "Custom"}</option>
        {PRESETS.map((p) => (
          <option key={p.mode} value={p.mode}>{zh ? p.zh : p.en}</option>
        ))}
      </select>
      <table>
        <thead>
          <tr><th />{bitNames.map((b) => <th key={b}>{b}</th>)}</tr>
        </thead>
        <tbody>
          {who.map((w, row) => (
            <tr key={w}>
              <th scope="row">{w}</th>
              {BITS.map((bit, i) => (
                <td key={bit}>
                  <input
                    type="checkbox"
                    aria-label={w + " " + bitNames[i]}
                    checked={(digits[row] & bit) !== 0}
                    onChange={() => toggle(row, bit)}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <code title={zh ? "对应的 chmod 数字" : "chmod number"}>{value}</code>
    </div>
  );
}

import { useT } from "../i18n";
import Icon, { BraceMark, type IconName } from "./Icon";

export type RailKey = "files" | "history" | "git" | "ssh" | "db" | "profiles" | "settings";

interface Item {
  key: RailKey;
  icon: IconName;
  remote?: boolean; // 远端相关的入口用紫色，和远程标签一致
}

const TOP: Item[] = [
  { key: "files", icon: "folder" },
  { key: "history", icon: "history" },
  { key: "git", icon: "gitBranch" },
  { key: "ssh", icon: "server", remote: true },
  { key: "db", icon: "database", remote: true },
];
const BOTTOM: Item[] = [
  { key: "profiles", icon: "key" },
  { key: "settings", icon: "settings" },
];

// 左侧功能栏。active 是当前打开着的那些入口，被一对大括号抱住
export default function Rail({
  active,
  disabled,
  onSelect,
}: {
  active: RailKey[];
  disabled: RailKey[];
  onSelect: (key: RailKey) => void;
}) {
  const t = useT();
  const render = ({ key, icon, remote }: Item) => {
    const on = active.includes(key);
    return (
      <button
        key={key}
        className={"rail-item" + (on ? " active" : "") + (remote ? " remote" : "")}
        aria-pressed={on}
        disabled={disabled.includes(key)}
        title={t(`rail.${key}.tip`)}
        onClick={() => onSelect(key)}
      >
        <span className="rail-icon">
          <BraceMark side="left" />
          <Icon name={icon} size={20} />
          <BraceMark side="right" />
        </span>
        <span>{t(`rail.${key}`)}</span>
      </button>
    );
  };
  return (
    <nav className="rail" aria-label={t("rail.label")}>
      {TOP.map(render)}
      <span className="rail-gap" />
      {BOTTOM.map(render)}
    </nav>
  );
}

import { useT } from "../i18n";

const KEYS: Record<string, string> = {
  test: "ssh.envTest",
  staging: "ssh.envStaging",
  production: "ssh.envProduction",
};

// 会话的环境标记。生产用琥珀色，和标签页上的一致，免得手一快连错机器
export default function EnvChip({ env }: { env?: string }) {
  const t = useT();
  if (!env || !KEYS[env]) return null;
  return <span className={"env-chip " + env}>{t(KEYS[env])}</span>;
}

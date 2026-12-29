import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Profile } from "../hooks/useProfiles";
import { useT } from "../i18n";

interface Balance {
  is_available: boolean;
  balance_infos: { currency: string; total_balance: string }[];
}

interface Snapshot {
  profile: Profile;
  amount?: Balance;
  at: number;
  pending?: boolean;
  error?: string;
}

const MINUTE = 60_000;

export default function ProfileBalance({ profile }: { profile: Profile }) {
  const t = useT();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [clock, setClock] = useState(0);
  // 保存同名配置组也可能更换密钥。只复用同一次读取的配置对象。
  const current = snapshot?.profile === profile ? snapshot : undefined;
  const age = current ? Math.floor((clock - current.at) / MINUTE) : 0;
  const amount = age < 10 ? current?.amount : undefined;
  useEffect(() => {
    if (!amount) return;
    // 仅更新本地时间，不轮询服务商。
    const timer = window.setInterval(() => setClock(Date.now()), MINUTE);
    return () => window.clearInterval(timer);
  }, [amount]);

  async function refresh() {
    const request = { profile, amount, at: current?.at ?? 0, pending: true };
    setSnapshot(request);
    try {
      const result = await invoke<Balance>("profile_balance", { profileId: profile.id });
      const now = Date.now();
      setClock(now);
      setSnapshot((old) => old === request ? { profile, amount: result, at: now } : old);
    } catch (e) {
      const error = ["network", "auth", "invalid", "rate", "changed"].includes(String(e)) ? String(e) : "invalid";
      setClock(Date.now());
      setSnapshot((old) => old === request
        ? { profile, error, at: request.at, amount: error === "network" ? amount : undefined }
        : old);
    }
  }

  const error = current?.error;
  const stale = !!amount && (age >= 5 || !!error);
  const warn = stale || !!error || amount?.is_available === false;
  const money = amount?.balance_infos.map((v) => v.currency + " " + v.total_balance).join(" · ");
  const label = current?.pending ? t("balance.loading") : money
    ? (stale ? t("balance.stale") + " " : "") + money
    : t(error ? "balance.failed" : "balance.check");
  const title = [
    "DeepSeek · " + t("balance.check"),
    money,
    amount && t("balance.age", { n: age }),
    amount && !amount.is_available && t("balance.insufficient"),
    error && t("balance." + error),
    t("balance.refresh"),
  ].filter(Boolean).join("\n");
  return (
    <button className={"status-profile clickable status-balance" + (warn ? " warning" : "")}
      title={title} aria-label={title} disabled={current?.pending} onClick={refresh}>
      {warn && "⚠ "}{label}
    </button>
  );
}

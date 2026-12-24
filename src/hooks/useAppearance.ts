import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { THEMES, LIGHT_THEME, applyTheme, type Theme } from "../themes";
import { usePersistedNumber, usePersistedString } from "./usePersisted";

// 换新默认主题时迁一次。usePersisted 首次挂载就会把默认值写进 localStorage，
// 所以存着旧默认 hyperdark 的人分不清是选的还是没动过；统一换到新默认，只做一次，
// 之后再选回 HyperDark 不会被改
function migrateDefaultTheme() {
  if (localStorage.getItem("ht-theme-ink")) return;
  if (localStorage.getItem("ht-theme") === "hyperdark") localStorage.setItem("ht-theme", THEMES[0].id);
  localStorage.setItem("ht-theme-ink", "1");
}
migrateDefaultTheme();

// 主题、明暗模式、缩放、背景图——所有影响"长什么样"的状态。
// 主题只持久化 id，对象每次从 THEMES 查回来，免得表里改了颜色老用户还在用存下来的旧值
export function useAppearance() {
  const [themeId, setThemeId] = usePersistedString("ht-theme", THEMES[0].id);
  const theme = THEMES.find((x) => x.id === themeId) ?? THEMES[0];
  const setTheme = (t: Theme) => setThemeId(t.id);

  const [appearance, setAppearance] = usePersistedString("ht-appearance", "dark");
  const [uiZoom, setUiZoom] = usePersistedNumber("ht-zoom", 1);
  const [fontSize, setFontSize] = usePersistedNumber("ht-fontsize", 14);

  // 跟随系统明暗
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const h = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener("change", h);
    return () => mq.removeEventListener("change", h);
  }, []);

  const effectiveTheme =
    appearance === "light"
      ? LIGHT_THEME
      : appearance === "system"
        ? systemDark
          ? theme
          : LIGHT_THEME
        : theme;
  useEffect(() => {
    applyTheme(effectiveTheme);
  }, [effectiveTheme]);

  // 缩放改了要让 xterm 重新 fit，否则行列数还是按旧尺寸算的
  useEffect(() => {
    // zoom 是非标准属性，CSSStyleDeclaration 的类型里没有它；
    // 走 setProperty 就不用 as any 把整个 style 对象的类型丢掉
    document.documentElement.style.setProperty("zoom", String(uiZoom));
    requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
  }, [uiZoom]);

  // 背景图落盘到应用配置目录，不走 localStorage——那边 5MB 配额一超就静默失败，
  // 用户设完壁纸重启发现没了还不知道为什么
  const [bgImage, setBgImage] = useState("");
  const [overlay, setOverlay] = usePersistedNumber("ht-overlay", 0.5);
  useEffect(() => {
    // 老版本存在 localStorage 里的顺手搬到文件，别让升级的人丢背景
    const legacy = localStorage.getItem("ht-bg");
    if (legacy) {
      setBgImage(legacy);
      invoke("save_bg_image", { dataUrl: legacy })
        .then(() => localStorage.removeItem("ht-bg"))
        .catch(() => {});
      return;
    }
    invoke<string | null>("load_bg_image")
      .then((d) => d && setBgImage(d))
      .catch(() => {});
  }, []);
  // 后端会拒绝过大的图。失败时要退回原来那张并把原因说出来——
  // 以前只 console.error，用户的体验是「选了张图，重启之后它没了」，
  // 而且完全不知道为什么
  const [bgError, setBgError] = useState("");
  const pickBg = (dataUrl: string) => {
    setBgError("");
    const previous = bgImage;
    setBgImage(dataUrl);
    invoke("save_bg_image", { dataUrl }).catch((e) => {
      setBgImage(previous);
      setBgError(String(e));
    });
  };

  return {
    bgError,
    theme,
    setTheme,
    effectiveTheme,
    appearance,
    setAppearance,
    uiZoom,
    setUiZoom,
    fontSize,
    setFontSize,
    bgImage,
    pickBg,
    overlay,
    setOverlay,
  };
}

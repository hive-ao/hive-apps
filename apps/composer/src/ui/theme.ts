/**
 * 하이브 테마 따라가기 — 같은 출처인 부모 문서의 토큰·글꼴·밝기를 옮겨 온다. 못 읽으면 index.html의 기본 색을 쓴다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
const TOKENS = [
  "background",
  "foreground",
  "card",
  "popover",
  "primary",
  "primary-foreground",
  "muted",
  "muted-foreground",
  "border",
  "success",
  "destructive",
  "radius",
];

export function followTheme(changed: () => void): void {
  let host: Document | undefined;
  try {
    host = window.parent !== window ? window.parent.document : undefined;
  } catch {
    host = undefined;
  }
  const scheme = matchMedia("(prefers-color-scheme: dark)");
  scheme.addEventListener("change", () => apply());
  if (!host?.body) return;
  const parent = host;

  const apply = () => {
    const root = parent.documentElement;
    const style = parent.defaultView!.getComputedStyle(root);
    // 토큰이 없는 부모면 기본 색을 그대로 둔다.
    if (!style.getPropertyValue("--background").trim()) return;
    const own = document.documentElement.style;
    for (const token of TOKENS) {
      const value = style.getPropertyValue(`--${token}`).trim();
      if (value) own.setProperty(`--${token}`, value);
      else own.removeProperty(`--${token}`);
    }
    own.colorScheme = root.classList.contains("dark") || root.dataset.theme === "dark" ? "dark" : "light";
    own.setProperty("--font", parent.defaultView!.getComputedStyle(parent.body).fontFamily);
    changed();
  };
  apply();
  // 테마는 <html>의 class·data-*와 <head>의 style로 바뀐다.
  const observer = new MutationObserver(apply);
  observer.observe(parent.documentElement, { attributes: true });
  observer.observe(parent.head, { childList: true, subtree: true, characterData: true });
  addEventListener("pagehide", () => observer.disconnect());
}

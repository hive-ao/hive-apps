/**
 * DOM 만들기 — 곡 이름·가사 같은 글은 늘 글 노드로만 넣는다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number | boolean | undefined | ((event: any) => void)> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (typeof value === "function") element.addEventListener(name, value);
    else if (value === true) element.setAttribute(name, "");
    else if (value !== false && value !== undefined) element.setAttribute(name, String(value));
  }
  element.append(...children);
  return element;
}

/** 다시 그려도 키보드 포커스가 같은 자리(`data-fk`)에 남게 한다. */
export function replaceKeepingFocus(parent: HTMLElement, ...children: Node[]): void {
  const active = document.activeElement;
  const key = active instanceof HTMLElement && parent.contains(active) ? active.dataset.fk : undefined;
  parent.replaceChildren(...children);
  if (key) parent.querySelector<HTMLElement>(`[data-fk="${key}"]`)?.focus({ preventScroll: true });
}

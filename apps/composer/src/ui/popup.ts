/**
 * 고르기 칸(listbox)과 동작 메뉴(menu). 브라우저 기본 select 대신 하이브 kit 모양으로 그린다.
 * 키보드: Enter·Space·↑↓로 열고, ↑↓·Home·End로 옮기고, Enter로 고르고, Esc로 닫는다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import { h } from "./dom.js";

export interface Item {
  value: string;
  label: string;
}

let open: { panel: HTMLElement; trigger: HTMLElement } | undefined;

export function closePopup(refocus = false): void {
  if (!open) return;
  const { panel, trigger } = open;
  open = undefined;
  panel.remove();
  trigger.setAttribute("aria-expanded", "false");
  if (refocus) trigger.focus();
}

/** 다시 그려 단추가 사라졌으면 그 목록도 닫는다. */
export function closeOrphanPopup(): void {
  if (open && !open.trigger.isConnected) closePopup();
}

addEventListener("pointerdown", (event) => {
  const target = event.target as Node;
  if (open && !open.panel.contains(target) && !open.trigger.contains(target)) closePopup();
});
addEventListener("resize", () => closePopup());
// 단추가 든 칸이 구를 때만 닫는다(재생 중 롤이 따라 구르는 것은 상관없다).
addEventListener("scroll", (event) => open && (event.target as Node).contains(open.trigger) && closePopup(), true);

function show(trigger: HTMLElement, kind: "listbox" | "menu", label: string, items: Item[], selected: string | undefined, pick: (value: string) => void): void {
  closePopup();
  const role = kind === "menu" ? "menuitem" : "option";
  const buttons = items.map(({ value, label }) =>
    h(
      "button",
      {
        type: "button",
        role,
        tabindex: -1,
        class: "mi",
        "aria-selected": kind === "listbox" ? String(value === selected) : undefined,
        click: () => {
          closePopup(true);
          pick(value);
        },
      },
      label,
    ),
  );
  const panel = h("div", { class: "popup", role: kind, "aria-label": label }, ...buttons);
  panel.addEventListener("keydown", (event) => {
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: buttons.length - 1 }[event.key];
    if (to !== undefined) buttons[(to + buttons.length) % buttons.length]?.focus();
    else if (event.key === "Escape") closePopup(true);
    else if (event.key === "Tab") return closePopup(true);
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  document.body.append(panel);
  trigger.setAttribute("aria-expanded", "true");
  open = { panel, trigger };

  // 단추 아래에 두고, 화면 밖으로 나가면 위·왼쪽으로 당긴다.
  const at = trigger.getBoundingClientRect();
  panel.style.minWidth = `${at.width}px`;
  const { offsetWidth: width, offsetHeight: height } = panel;
  panel.style.left = `${Math.max(4, Math.min(at.left, innerWidth - width - 4))}px`;
  const below = at.bottom + 4;
  panel.style.top = `${below + height <= innerHeight - 4 ? below : Math.max(4, at.top - height - 4)}px`;
  (buttons.find((b) => b.getAttribute("aria-selected") === "true") ?? buttons[0])?.focus({ preventScroll: true });
}

function trigger(kind: "listbox" | "menu", attrs: Record<string, string>, openIt: (button: HTMLButtonElement) => void): HTMLButtonElement {
  const button = h("button", { type: "button", "aria-haspopup": kind, "aria-expanded": "false", ...attrs, class: `pop ${attrs.class ?? ""}` });
  button.addEventListener("click", () => (open?.trigger === button ? closePopup() : openIt(button)));
  button.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      openIt(button);
    }
  });
  return button;
}

/** 값을 고르는 칸. 접근성 이름은 「라벨: 고른 값」이다. */
export function select(label: string, items: Item[], selected: string, pick: (value: string) => void, attrs: Record<string, string> = {}): HTMLButtonElement {
  const current = items.find((i) => i.value === selected)?.label ?? "";
  const button = trigger("listbox", { "aria-label": `${label}: ${current}`, ...attrs }, (b) => show(b, "listbox", label, items, selected, pick));
  button.append(h("span", {}, current));
  return button;
}

/** 누르면 펼쳐지는 동작 목록. */
export function menu(label: string, items: Item[], pick: (value: string) => void, attrs: Record<string, string> = {}): HTMLButtonElement {
  const button = trigger("menu", attrs, (b) => show(b, "menu", label, items, undefined, pick));
  button.append(h("span", {}, label));
  return button;
}

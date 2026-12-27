/**
 * 되묻기·글 입력 창 — `<dialog>`라 Esc로 닫힌다. 앱 iframe에서 `confirm()`이 막힐 수 있어 직접 그린다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import { h } from "./dom.js";

interface Ask {
  title: string;
  message?: string;
  ok: string;
  danger?: boolean;
  /** 있으면 글을 고치는 창이다. */
  value?: string;
  multiline?: boolean;
  maxLength?: number;
}

/** 확인하면 입력한 글(입력이 없으면 빈 글), 취소하면 `undefined`. */
export function ask({ title, message, ok, danger, value, multiline, maxLength }: Ask): Promise<string | undefined> {
  const field =
    value === undefined
      ? undefined
      : multiline
        ? h("textarea", { "aria-label": title, rows: 10, maxlength: maxLength })
        : h("input", { type: "text", "aria-label": title, maxlength: maxLength });
  if (field) field.value = value!;
  const form = h(
    "form",
    { method: "dialog" },
    h("h2", {}, title),
    ...(message ? [h("p", {}, message)] : []),
    ...(field ? [field] : []),
    h("div", { class: "actions" }, h("button", { value: "cancel", formnovalidate: true }, "취소"), h("button", { value: "ok", class: danger ? "danger" : "primary" }, ok)),
  );
  // Enter가 첫 단추(취소)를 누르지 않게 한다.
  if (field instanceof HTMLInputElement) {
    field.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      dialog.close("ok");
    });
  }
  const dialog = h("dialog", { "aria-label": title }, form);
  document.body.append(dialog);
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(dialog.returnValue === "ok" ? (field?.value ?? "") : undefined);
    });
  });
}

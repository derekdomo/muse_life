// L2.2 dialog focus management (muse_life plans.md): a true modal
// dialog takes focus on open, keeps Tab / Shift+Tab inside itself,
// closes on Escape, and hands focus back to the element that opened
// it. Pure DOM helpers, exported so validate-l2-accessibility.mjs
// can drive the REAL functions against a fake DOM.
//
// The only true dialog in this app is the full-screen Reader. The
// inline panels （目录 / 选文条 / 对这段提问 / 各种展开表单） are part of
// normal page flow and deliberately do NOT trap focus.

// Everything a keyboard can land on. Disabled controls and hidden
// inputs are excluded by the selector; visibility is checked per
// element below because the dialog's content changes while it is
// open (TOC opens, a selection bar appears, banners come and go),
// so the list is re-queried on EVERY Tab, never cached.
export const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), ' +
  'select:not([disabled]), textarea:not([disabled]), summary, ' +
  '[tabindex]:not([tabindex="-1"])';

export function visibleFocusableControls(container: ParentNode): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) =>
      !el.hidden &&
      el.getAttribute("aria-hidden") !== "true" &&
      el.getClientRects().length > 0,
  );
}

// On open: focus the dialog's first visible control; if it has none
// (still loading), focus the dialog container itself (tabIndex -1)
// so focus is inside the dialog either way.
export function focusDialogInitial(container: HTMLElement): void {
  const first = visibleFocusableControls(container)[0];
  (first ?? container).focus();
}

export interface DialogKeyEvent {
  key: string;
  shiftKey: boolean;
  preventDefault: () => void;
}

// One keydown inside an open dialog. Returns true when the key was
// handled (Escape closed the dialog, or Tab was kept inside it).
// Tab in the middle of the control list is left to the browser;
// only the wrap-around ends — and focus that is somehow outside the
// list — are intercepted, always against a freshly queried list.
export function handleDialogKeyDown(
  event: DialogKeyEvent,
  container: HTMLElement,
  activeElement: Element | null,
  onClose: () => void,
): boolean {
  if (event.key === "Escape") {
    event.preventDefault();
    onClose();
    return true;
  }
  if (event.key !== "Tab") return false;
  const controls = visibleFocusableControls(container);
  if (controls.length === 0) {
    event.preventDefault();
    container.focus();
    return true;
  }
  const first = controls[0] as HTMLElement;
  const last = controls[controls.length - 1] as HTMLElement;
  const index = controls.indexOf(activeElement as HTMLElement);
  if (index === -1) {
    // Focus is on the container or escaped the list (e.g. the
    // focused control just unmounted): pull it back inside.
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
    return true;
  }
  if (event.shiftKey && index === 0) {
    event.preventDefault();
    last.focus();
    return true;
  }
  if (!event.shiftKey && index === controls.length - 1) {
    event.preventDefault();
    first.focus();
    return true;
  }
  return false;
}

// On close: back to the triggering element when it is still in the
// document and usable; otherwise the caller's safe fallback (this
// app: the current bottom-nav tab), so focus never drops to <body>
// silently.
export function restoreDialogFocus(
  trigger: HTMLElement | null,
  fallback: () => HTMLElement | null,
): void {
  if (
    trigger &&
    trigger.isConnected &&
    !(trigger as HTMLButtonElement).disabled
  ) {
    trigger.focus();
    return;
  }
  fallback()?.focus();
}

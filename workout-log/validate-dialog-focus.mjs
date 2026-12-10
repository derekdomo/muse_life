// L2.2 validation — modal dialog keyboard focus, visible focus,
// and non-colour selected state (client presentation only).
//
// This runs the REAL production helpers extracted verbatim from
// client/src/App.tsx (DIALOG_FOCUSABLE_SELECTOR through
// restoreDialogTrigger) against fake DOM elements. It covers:
//  - live filtering of disconnected / disabled / hidden / inert /
//    aria-hidden / negative-tabindex / display:none /
//    visibility:hidden candidates;
//  - initial focus on the first usable control, with the labelled
//    dialog container as the no-usable-control fallback;
//  - Tab and Shift+Tab in the middle, at both boundaries, and when
//    focus starts outside the dialog;
//  - dynamic content: a control added after opening (the expanded
//    「练到哪里」 shape) joins the cycle on the next Tab, and leaves
//    it again when hidden, because candidates are re-queried live;
//  - Escape closing, trigger restoration, and safe no-ops for a
//    removed / disabled / hidden trigger;
//  - the single focus-visible CSS rule (button, link, input,
//    select, textarea, summary, dialog container) and the
//    shape/weight cue for fill-led selected controls;
//  - source wiring proving Escape, the close button and the
//    backdrop all unmount through the same cleanup, which restores
//    scroll first and then the exact trigger;
//  - three actual mutations of the production code, each shown to
//    flip a behaviour the unmutated code gets right.
//
// No server action, sync, training record or real data is touched.
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const clientSrc = readFileSync(new URL('./client/src/App.tsx', import.meta.url), 'utf8');
const themeSrc = readFileSync(new URL('./client/src/theme.css', import.meta.url), 'utf8');

let passed = 0;
let failures = 0;
function check(name, ok, note = '') {
  if (ok) passed++;
  else failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${note ? ` (${note})` : ''}`);
}
function matchDelim(s, start, open, close) {
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    if (s[i] === open) depth++;
    else if (s[i] === close) { depth--; if (depth === 0) return i; }
  }
  throw new Error('unbalanced delimiters');
}
function extractFunctionEnd(source, name) {
  const idx = source.search(new RegExp(`function ${name}\\(`));
  if (idx < 0) throw new Error(`function ${name} not found`);
  const openParen = source.indexOf('(', idx);
  const closeParen = matchDelim(source, openParen, '(', ')');
  const bodyStart = source.indexOf('{', closeParen);
  return matchDelim(source, bodyStart, '{', '}') + 1;
}

const chunkStart = clientSrc.indexOf('export const DIALOG_FOCUSABLE_SELECTOR');
const chunkEnd = extractFunctionEnd(clientSrc, 'restoreDialogTrigger');
if (chunkStart < 0) throw new Error('dialog focus chunk not found');
const productionCode = clientSrc.slice(chunkStart, chunkEnd).replace(/^export /gm, '');

const fakeWindow = {
  getComputedStyle: (element) => element._style,
};
function load(code) {
  return new Function('window',
    `${stripTypeScriptTypes(code)}\nreturn { DIALOG_FOCUSABLE_SELECTOR, isDialogFocusable, dialogFocusableElements, dialogTabTarget, focusInitialDialogElement, handleDialogKeyDown, restoreDialogTrigger };`,
  )(fakeWindow);
}
const prod = load(productionCode);

// Fake DOM: focus() records its options and becomes the active
// element, exactly the surface the production helpers use.
let active = null;
function el(name, overrides = {}) {
  return {
    name,
    isConnected: true,
    tabIndex: 0,
    disabled: false,
    _blockedAncestor: false,
    _rects: [{}],
    _style: { display: 'block', visibility: 'visible' },
    focusCalls: [],
    closest() { return this._blockedAncestor ? {} : null; },
    getClientRects() { return this._rects; },
    focus(options) { this.focusCalls.push(options ?? null); active = this; },
    ...overrides,
  };
}
function dialog(candidates) {
  const container = el('dialog', { tabIndex: -1 });
  container.candidates = candidates;
  container.lastSelector = null;
  container.querySelectorAll = function querySelectorAll(selector) {
    this.lastSelector = selector;
    return this.candidates;
  };
  return container;
}
function keyEvent(key, shiftKey = false) {
  return {
    key,
    shiftKey,
    prevented: 0,
    preventDefault() { this.prevented++; },
  };
}

// --- F1: candidate selector + live usability filtering ------------
{
  for (const part of ['a[href]', 'button:not([disabled])', 'input:not([disabled])',
    'select:not([disabled])', 'textarea:not([disabled])', 'summary', '[tabindex]']) {
    check(`F1 selector includes ${part}`, prod.DIALOG_FOCUSABLE_SELECTOR.includes(part));
  }
  const close = el('close');
  const link = el('video-link');
  const toggle = el('muscles-toggle');
  const container = dialog([
    el('disconnected', { isConnected: false }),
    close,
    el('disabled', { disabled: true }),
    el('negative', { tabIndex: -1 }),
    el('hidden-or-inert-ancestor', { _blockedAncestor: true }),
    el('no-rects', { _rects: [] }),
    link,
    el('display-none', { _style: { display: 'none', visibility: 'visible' } }),
    el('visibility-hidden', { _style: { display: 'block', visibility: 'hidden' } }),
    toggle,
  ]);
  const found = prod.dialogFocusableElements(container);
  check('F1 filtering: only currently visible, enabled, connected controls remain, in DOM order',
    found.length === 3 && found[0] === close && found[1] === link && found[2] === toggle,
    found.map((item) => item.name).join(','));
  check('F1 filtering: the live query uses the production selector',
    container.lastSelector === prod.DIALOG_FOCUSABLE_SELECTOR);
}

// --- F2: initial focus ---------------------------------------------
{
  const close = el('close');
  const container = dialog([el('disabled', { disabled: true }), close, el('toggle')]);
  active = null;
  const target = prod.focusInitialDialogElement(container);
  check('F2 initial: first usable control (close button) receives focus',
    target === close && active === close);
  check('F2 initial: focus does not scroll the locked page behind the modal',
    close.focusCalls.length === 1 && close.focusCalls[0]?.preventScroll === true);

  const empty = dialog([el('disabled', { disabled: true }), el('hidden', { _rects: [] })]);
  active = null;
  const fallback = prod.focusInitialDialogElement(empty);
  check('F2 initial: no usable control falls back to the labelled dialog container',
    fallback === empty && active === empty);
}

// --- F3: Tab / Shift+Tab boundaries --------------------------------
{
  const close = el('close');
  const link = el('link');
  const toggle = el('toggle');
  const container = dialog([close, link, toggle]);
  let closes = 0;
  const onClose = () => { closes++; };

  let event = keyEvent('Tab');
  check('F3 Tab: middle control advances and the browser default is prevented',
    prod.handleDialogKeyDown(event, container, link, onClose) === true
    && active === toggle && event.prevented === 1);
  event = keyEvent('Tab');
  prod.handleDialogKeyDown(event, container, toggle, onClose);
  check('F3 Tab: last control wraps to the first, never leaving the dialog', active === close);
  event = keyEvent('Tab', true);
  prod.handleDialogKeyDown(event, container, close, onClose);
  check('F3 Shift+Tab: first control wraps to the last', active === toggle && event.prevented === 1);
  event = keyEvent('Tab', true);
  prod.handleDialogKeyDown(event, container, toggle, onClose);
  check('F3 Shift+Tab: middle movement goes backwards', active === link);

  const outside = el('page-behind-modal');
  prod.handleDialogKeyDown(keyEvent('Tab'), container, outside, onClose);
  check('F3 Tab: focus outside the dialog is pulled to the first control', active === close);
  prod.handleDialogKeyDown(keyEvent('Tab', true), container, outside, onClose);
  check('F3 Shift+Tab: focus outside the dialog is pulled to the last control', active === toggle);
  prod.handleDialogKeyDown(keyEvent('Tab'), container, container, onClose);
  check('F3 Tab: from the container fallback, Tab enters at the first control', active === close);
  check('F3 Tab: trapping never closes the dialog', closes === 0);

  const other = keyEvent('a');
  check('F3 other keys: not handled and not prevented',
    prod.handleDialogKeyDown(other, container, close, onClose) === false && other.prevented === 0);

  const empty = dialog([]);
  active = outside;
  const emptyEvent = keyEvent('Tab');
  prod.handleDialogKeyDown(emptyEvent, empty, outside, onClose);
  check('F3 no usable control: Tab stays on the dialog container',
    active === empty && emptyEvent.prevented === 1);
}

// --- F4: dynamic content is re-queried on every Tab ---------------
{
  const close = el('close');
  const toggle = el('muscles-toggle');
  const container = dialog([close, toggle]);
  prod.handleDialogKeyDown(keyEvent('Tab'), container, toggle, () => {});
  check('F4 dynamic: before expansion the toggle is last and wraps to close', active === close);

  // The real 「练到哪里」 panel currently adds text/diagram only, but
  // the trap must stay correct for any control an expansion adds.
  const expandedControl = el('expanded-panel-control');
  container.candidates = [close, toggle, expandedControl];
  prod.handleDialogKeyDown(keyEvent('Tab'), container, toggle, () => {});
  check('F4 dynamic: a control added by expansion joins the cycle immediately',
    active === expandedControl);
  prod.handleDialogKeyDown(keyEvent('Tab'), container, expandedControl, () => {});
  check('F4 dynamic: the new last control wraps to close', active === close);
  prod.handleDialogKeyDown(keyEvent('Tab', true), container, close, () => {});
  check('F4 dynamic: Shift+Tab from close reaches the new last control',
    active === expandedControl);

  expandedControl._rects = [];
  prod.handleDialogKeyDown(keyEvent('Tab'), container, toggle, () => {});
  check('F4 dynamic: hiding the expanded control removes it from the cycle at once',
    active === close);
  toggle.disabled = true;
  prod.handleDialogKeyDown(keyEvent('Tab'), container, close, () => {});
  check('F4 dynamic: disabling a control removes it too (single control keeps focus)',
    active === close);
}

// --- F5: Escape + trigger restoration / safe degradation ----------
{
  const trigger = el('guide-trigger');
  const close = el('close');
  const container = dialog([close]);
  let closes = 0;
  const event = keyEvent('Escape');
  check('F5 Escape: handled, prevented, and closes exactly once',
    prod.handleDialogKeyDown(event, container, close, () => { closes++; }) === true
    && closes === 1 && event.prevented === 1);

  active = close;
  check('F5 restore: the exact connected trigger regains focus',
    prod.restoreDialogTrigger(trigger) === true && active === trigger);
  check('F5 restore: restoration does not undo the restored scroll position',
    trigger.focusCalls.at(-1)?.preventScroll === true);

  for (const [label, gone] of [
    ['removed', el('removed', { isConnected: false })],
    ['disabled', el('disabled', { disabled: true })],
    ['hidden', el('hidden', { _rects: [] })],
    ['inert/hidden ancestor', el('blocked', { _blockedAncestor: true })],
    ['display:none', el('none', { _style: { display: 'none', visibility: 'visible' } })],
  ]) {
    active = close;
    let threw = false;
    let result;
    try { result = prod.restoreDialogTrigger(gone); } catch { threw = true; }
    check(`F5 restore: ${label} trigger is a safe no-op`,
      !threw && result === false && active === close && gone.focusCalls.length === 0);
  }
  check('F5 restore: a null trigger is a safe no-op', prod.restoreDialogTrigger(null) === false);
}

// --- F6: actual mutations flip production behaviour ----------------
{
  const a = el('a');
  const b = el('b');
  const c = el('c');

  const wrapNeedle = '(currentIndex + 1) % focusable.length';
  check('F6 mutation 1 setup: wrap expression exists in production code',
    productionCode.includes(wrapNeedle));
  const noWrap = load(productionCode.replace(wrapNeedle, 'currentIndex + 1'));
  check('F6 mutation 1: removing the modulo breaks last->first wrap (production wraps)',
    prod.dialogTabTarget([a, b, c], c, false) === a
    && noWrap.dialogTabTarget([a, b, c], c, false) !== a);

  const connectedNeedle = 'if (!trigger || !trigger.isConnected';
  check('F6 mutation 2 setup: trigger connected check exists in production code',
    productionCode.includes(connectedNeedle));
  const unsafeRestore = load(productionCode.replace(connectedNeedle, 'if (!trigger'));
  const removed = el('removed-trigger', { isConnected: false });
  check('F6 mutation 2: dropping isConnected focuses a removed trigger (production refuses)',
    prod.restoreDialogTrigger(removed) === false
    && unsafeRestore.restoreDialogTrigger(removed) === true);

  const disabledNeedle = 'if ((element as HTMLButtonElement).disabled) return false;';
  check('F6 mutation 3 setup: disabled filter exists in production code',
    productionCode.includes(disabledNeedle));
  const allowsDisabled = load(productionCode.replace(disabledNeedle, ''));
  const disabled = el('disabled', { disabled: true });
  check('F6 mutation 3: dropping the disabled filter admits a disabled control (production excludes it)',
    prod.isDialogFocusable(disabled) === false
    && allowsDisabled.isDialogFocusable(disabled) === true);
}

// --- F7: focus-visible + non-colour selected state CSS -------------
{
  const rules = [...themeSrc.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map((match) => ({ selectors: match[1].trim(), body: match[2].trim() }));
  const focusRules = rules.filter((rule) => rule.selectors.includes(':focus-visible'));
  check('F7 CSS: exactly one focus-visible rule, so no later weaker rule can override it',
    focusRules.length === 1, `${focusRules.length} rules`);
  const focus = focusRules[0] ?? { selectors: '', body: '' };
  for (const selector of ['button:focus-visible', 'a[href]:focus-visible', 'input:focus-visible',
    'select:focus-visible', 'textarea:focus-visible', 'summary:focus-visible',
    '[role="dialog"][tabindex]:focus-visible']) {
    check(`F7 CSS: focus-visible covers ${selector}`, focus.selectors.includes(selector));
  }
  check('F7 CSS: focus is a 3px solid outline with offset plus an outer ring (shape, not hue alone)',
    /outline:\s*3px solid var\(--text\)/.test(focus.body)
    && /outline-offset:\s*2px/.test(focus.body)
    && /box-shadow:\s*0 0 0 5px var\(--accent\)/.test(focus.body));

  const selected = rules.find((rule) => rule.body.includes('inset 0 0 0 2px currentColor'));
  check('F7 CSS: fill-led selected controls also get a thicker inset border and heavier type',
    Boolean(selected) && /font-weight:\s*900/.test(selected.body));
  for (const selector of ['.unit-switch button[aria-pressed="true"]',
    '.plate-tool-presets button[aria-pressed="true"]',
    '.rest-timer-controls button[aria-pressed="true"]',
    '.guided-rest-manual .rest-timer-durations button[aria-pressed="true"]',
    '.pain-chip[aria-pressed="true"]', '.mode-toggle-button.is-active', '.start-tab.is-active']) {
    check(`F7 CSS: non-colour selected cue covers ${selector}`,
      Boolean(selected) && selected.selectors.includes(selector));
  }
}

// --- W: source wiring ----------------------------------------------
{
  const dialogStart = clientSrc.indexOf('function ExerciseGuideDialog(');
  const dialogEnd = clientSrc.indexOf('// --- W-UI-001', dialogStart);
  const dialogSrc = clientSrc.slice(dialogStart, dialogEnd);
  check('W wiring: dialog container is labelled, modal and programmatically focusable',
    dialogSrc.includes('role="dialog" aria-modal="true" aria-labelledby="guide-title" tabIndex={-1}'));
  check('W wiring: opening focuses through the production initial-focus helper',
    dialogSrc.includes('focusInitialDialogElement(dialogRef.current)'));
  check('W wiring: keydown goes through the production trap with the live active element',
    dialogSrc.includes('handleDialogKeyDown(event, dialogRef.current, document.activeElement'));
  check('W wiring: scroll lock and captured position are preserved',
    dialogSrc.includes('const scrollYAtOpen = window.scrollY')
    && dialogSrc.includes('document.body.style.overflow = "hidden"')
    && dialogSrc.includes('document.body.style.overflow = previousOverflow'));
  const scrollRestoreAt = dialogSrc.indexOf('window.scrollTo(0, scrollYAtOpen)');
  const triggerRestoreAt = dialogSrc.indexOf('restoreDialogTrigger(trigger)');
  check('W wiring: cleanup restores scroll before returning focus to the trigger',
    scrollRestoreAt >= 0 && triggerRestoreAt > scrollRestoreAt);
  check('W wiring: close button and backdrop both close through onClose (same cleanup as Escape)',
    dialogSrc.includes('aria-label="关闭动作要领" onClick={onClose}')
    && dialogSrc.includes('if (event.target === event.currentTarget) onClose();'));
  check('W wiring: both guide entry points capture their exact trigger button',
    clientSrc.includes('onOpenGuide(guide, exercise.key, event.currentTarget)')
    && clientSrc.includes('setSelectedGuide({ guide, key: item.group.key, trigger: event.currentTarget })'));
  check('W wiring: the mount effect is not re-run by inline onClose / timer renders',
    dialogSrc.includes('onCloseRef.current = onClose') && dialogSrc.includes('  }, []);'));
  check('W wiring: important states keep text/symbol/number channels',
    clientSrc.includes('{done ? "已完成" : "未完成"}')
    && clientSrc.includes('setSaveStatusLabel(status)')
    && clientSrc.includes('第 {tip.level} 档')
    && clientSrc.includes('stateText')
    && clientSrc.includes('<span aria-hidden="true">●</span> 主要'));
}

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);

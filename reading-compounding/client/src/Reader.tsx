import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiRequest } from "./api";
import { MutationStatus, rejectionText, retryHandler, useOpNotice } from "./MutationStatus";
import { sanitizeChapterHtml } from "./epub";
import { newRequestId, type Book } from "./lib";
import { Provenance } from "./Provenance";
import { ReadState } from "./ReadStates";
import {
  focusDialogInitial,
  handleDialogKeyDown,
  restoreDialogFocus,
} from "./dialogFocus";

// Find the text node + local offset for a global char offset inside a
// container (offset counts textContent chars — the same measure used
// when a snippet is captured and when the position is saved).
function locateOffset(
  root: HTMLElement,
  target: number,
): { node: Text; offset: number } | null {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let remaining = target;
  let node = walker.nextNode() as Text | null;
  let last: Text | null = null;
  while (node) {
    last = node;
    if (remaining <= node.data.length) return { node, offset: remaining };
    remaining -= node.data.length;
    node = walker.nextNode() as Text | null;
  }
  return last ? { node: last, offset: last.data.length } : null;
}

function scrollToOffset(root: HTMLElement, target: number) {
  const loc = locateOffset(root, target);
  if (!loc) return;
  const range = document.createRange();
  range.setStart(loc.node, loc.offset);
  range.setEnd(loc.node, loc.offset);
  const rect = range.getBoundingClientRect();
  const top = window.scrollY + rect.top - 120;
  window.scrollTo({ top: Math.max(0, top) });
}

// Char offset of the first visible text near the top of the viewport.
function currentTopOffset(root: HTMLElement): number {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let acc = 0;
  let node = walker.nextNode() as Text | null;
  while (node) {
    const range = document.createRange();
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    if (rect.bottom > 90) {
      // Estimate the local offset from the vertical fraction visible.
      if (rect.top >= 90 || rect.height === 0) return acc;
      const frac = Math.min(1, Math.max(0, (90 - rect.top) / rect.height));
      return acc + Math.floor(node.data.length * frac);
    }
    acc += node.data.length;
    node = walker.nextNode() as Text | null;
  }
  return acc;
}

interface SelectionInfo {
  text: string;
  charOffset: number;
  // Capture-time binding (CMP-READ-001 P1): the DISPLAYED chapter
  // this text was selected in — its snapshot idx, title and pinned
  // live version, frozen at capture time. A later chapter request
  // or response can never re-point a held selection at a chapter
  // its text did not come from.
  chapterIdx: number;
  chapterLabel: string | null;
  liveVersion: string | null;
}

// The DISPLAY SNAPSHOT (CMP-READ-001): the one version of the book
// this reader is actually showing — chapter body, title, TOC and
// the live-version token + edition label it belongs to, as one
// unit. Only data whose liveVersion matches the pinned version (or
// the first load that SETS the pin) may enter it; a late response
// from a different version never overwrites the displayed body,
// TOC, label or selection — it only raises the stale banner.
// `generation` is the switch generation that produced this
// snapshot: 0 for the reader's initial load, incremented on every
// explicit version switch. Position restore keys on it — a
// post-switch snapshot always restores to the top, never to the
// pre-switch start/book offset.
interface DisplaySnapshot {
  idx: number;
  found: boolean;
  title: string | null;
  html: string;
  toc: Array<{ idx: number; title: string }>;
  liveVersion: string | null;
  versionLabel: string | null;
  generation: number;
}

// One getChapter response, as the admission decision sees it.
export interface ChapterResponseData {
  forbidden: boolean;
  found: boolean;
  title: string | null;
  html: string;
  toc: Array<{ idx: number; title: string }>;
  liveVersion: string | null;
  versionLabel: string | null;
}

// The reader's version-pin state, as the admission decision sees
// it. `pinned === undefined` means no version is settled (initial
// load, or an explicit switch whose new version has not landed
// yet). During an explicit switch, `awaitingNewVersion` is set and
// `switchFromVersion` records the version pinned BEFORE the switch.
export interface ReaderVersionState {
  pinned: string | null | undefined;
  awaitingNewVersion: boolean;
  switchFromVersion: string | null | undefined;
  // The chapter idx the in-flight switch targets (chapter 0 —
  // a switch always restarts from the beginning). While
  // awaiting, ONLY a response for this idx may complete the
  // switch; a response for any other chapter (e.g. one a stray
  // navigation requested) is ignored for switch purposes, so
  // ordinary navigation can never preempt "从头阅读".
  switchTargetIdx?: number;
}

export type ChapterAdmission =
  // The response enters the display snapshot; `pinned` is the pin
  // after admission (set on first load / on a completed switch,
  // unchanged on a same-version chapter move).
  | { kind: "admit"; pinned: string | null; snapshot: DisplaySnapshot }
  // Awaiting a switch and the response still carries the OLD
  // version (e.g. the chapter-0 cache): ignored wholesale — no
  // pin, no snapshot, no state change.
  | { kind: "ignore" }
  // A different version than the settled pin arrived outside a
  // switch: the display stays; only the stale banner is raised.
  | { kind: "stale" }
  // No usable response (nothing yet, or forbidden): the current
  // display — snapshot and selection draft included — is kept.
  | { kind: "skip" };

// Display-snapshot admission (CMP-READ-001 + P1 switch fix). Pure
// and exported so validate-reader-switch.mjs can drive the REAL
// decision through the cached-response-first / new-response-first
// orderings.
export function admitChapterResponse(
  state: ReaderVersionState,
  requestedIdx: number,
  generation: number,
  data: ChapterResponseData | undefined,
): ChapterAdmission {
  if (!data || data.forbidden) return { kind: "skip" };
  if (state.awaitingNewVersion) {
    // Target check first: the switch completes ONLY on a
    // response for the switch's own target chapter (chapter 0).
    // Any other chapter's response — whatever version it
    // carries — must not clear the awaiting state or re-pin:
    // the owner chose "从头阅读", and a chapter-1 response
    // landing early would silently skip that choice.
    if (requestedIdx !== (state.switchTargetIdx ?? 0)) {
      return { kind: "ignore" };
    }
    // The switch completes only on the first response whose
    // version DIFFERS from the pre-switch pin. An old-version
    // response here is a cache echo of the version being left:
    // admitting it would re-pin the old version and make the
    // real new-version response look stale — the switch would
    // fail. Ignore it entirely.
    if (data.liveVersion === (state.switchFromVersion ?? null)) {
      return { kind: "ignore" };
    }
    return {
      kind: "admit",
      pinned: data.liveVersion,
      snapshot: {
        idx: requestedIdx,
        found: data.found,
        title: data.title,
        html: data.html,
        toc: data.toc,
        liveVersion: data.liveVersion,
        versionLabel: data.versionLabel,
        generation,
      },
    };
  }
  if (
    state.pinned === undefined ||
    data.liveVersion === (state.pinned ?? null)
  ) {
    return {
      kind: "admit",
      pinned: data.liveVersion,
      snapshot: {
        idx: requestedIdx,
        found: data.found,
        title: data.title,
        html: data.html,
        toc: data.toc,
        liveVersion: data.liveVersion,
        versionLabel: data.versionLabel,
        generation,
      },
    };
  }
  return { kind: "stale" };
}

// Position-restore decision (CMP-READ-001 P1): the start/book
// offsets describe the INITIAL generation only. After an explicit
// switch (generation > 0) the new version is read from the
// beginning — the restore target is always the top (0), whatever
// the old startOffset or the book's saved offset say.
export function restoreTargetOffset(args: {
  generation: number;
  snapshotIdx: number;
  startChapter?: number;
  startOffset?: number | null;
  bookChapter: number;
  bookOffset: number;
}): number {
  if (args.generation > 0) return 0;
  if (args.startChapter === args.snapshotIdx && args.startOffset != null) {
    return args.startOffset;
  }
  if (args.snapshotIdx === args.bookChapter) return args.bookOffset;
  return 0;
}

// Capture a selection AGAINST the display snapshot (CMP-READ-001
// P1): idx / title / live version are frozen from the snapshot on
// screen at capture time. No snapshot (or a chapter with no stored
// body) means no capture.
export function captureSelectionBinding(
  snapshot: DisplaySnapshot | null,
  text: string,
  charOffset: number,
): SelectionInfo | null {
  if (!snapshot || !snapshot.found) return null;
  return {
    text,
    charOffset,
    chapterIdx: snapshot.idx,
    chapterLabel: snapshot.title,
    liveVersion: snapshot.liveVersion,
  };
}

// The createSnippet payload for a held selection: built ONLY from
// the capture-time binding — never from the currently requested
// chapter or any later ref value.
export function snippetSavePayload(
  bookId: number,
  requestId: string,
  sel: SelectionInfo,
): {
  requestId: string;
  bookId: number;
  text: string;
  chapterIdx: number;
  chapterLabel: string | null;
  charOffset: number;
  liveVersion: string | null;
} {
  return {
    requestId,
    bookId,
    text: sel.text,
    chapterIdx: sel.chapterIdx,
    chapterLabel: sel.chapterLabel,
    charOffset: sel.charOffset,
    liveVersion: sel.liveVersion,
  };
}

// Writes (position saves, snippet saves) are allowed only under a
// settled pin with no switch in flight: during an explicit switch
// the pin is unset AND awaitingNewVersion is set, and either one
// alone blocks the write.
export function readerWritesBlocked(state: {
  pinned: string | null | undefined;
  awaitingNewVersion: boolean;
}): boolean {
  return state.pinned === undefined || state.awaitingNewVersion;
}

// The switch state machine (CMP-READ-001 P1 failure recovery).
// The switch's loading / error / retry state is accounted
// SEPARATELY from the display snapshot: a failed target request
// never touches what is on screen, it only moves the phase.
//   idle          — no switch has run in this reader session.
//   switching     — a switch attempt is unresolved and its
//                   chapter-0 target request has not failed.
//   switch-failed — the target request failed (query error, or
//                   a forbidden/skip response): the display and
//                   any selection draft stay exactly as they
//                   were, writes stay blocked, and the ONLY way
//                   forward offered is retrying the SAME switch
//                   (same switchFromVersion, same generation,
//                   same chapter-0 target — just a refetch).
//   switch-done   — a switch completed: the displayed snapshot
//                   belongs to a post-switch generation under a
//                   settled pin; normal navigation resumes.
export type SwitchPhase = "idle" | "switching" | "switch-failed" | "switch-done";

export function resolveSwitchPhase(state: {
  awaitingNewVersion: boolean;
  targetFailed: boolean;
  switchCompleted: boolean;
}): SwitchPhase {
  if (state.awaitingNewVersion) {
    return state.targetFailed ? "switch-failed" : "switching";
  }
  return state.switchCompleted ? "switch-done" : "idle";
}

// The version-check verdict (CMP-READ-001 P1): what "检查新版本"
// may honestly say. "已是最新版本" is allowed ONLY under a
// settled pin whose version equals the live version. While a
// switch is unresolved the check must say the switch is not
// complete — never "current" — and with the pin unset outside a
// switch the version is simply not yet determined.
export type VersionCheckOutcome =
  | { kind: "current"; message: string }
  | { kind: "switch-pending"; message: string }
  | { kind: "unsettled"; message: string }
  | { kind: "unknown"; message: string }
  | { kind: "stale" };

export function resolveVersionCheck(args: {
  forbidden: boolean;
  found: boolean;
  pinned: string | null | undefined;
  awaitingNewVersion: boolean;
  liveVersion: string | null;
}): VersionCheckOutcome {
  if (args.forbidden) {
    // L2.4: no-permission is its own state, not a generic unknown
    // (the kind stays "unknown" — never "current").
    return { kind: "unknown", message: "⛔ 无权限：当前身份未通过所有者校验，版本信息没有返回；这不是已是最新，也不是读取失败。" };
  }
  if (!args.found) {
    return { kind: "unknown", message: "◑ 部分数据：这本书的版本记录读不到（可能已被删除），暂时无法确认版本；正文快照仍是打开时的样子。" };
  }
  if (args.awaitingNewVersion) {
    return {
      kind: "switch-pending",
      message: "◐ 加载中：新版本尚未切换完成，切换完成前显示的仍是切换前的内容。",
    };
  }
  if (args.pinned === undefined) {
    return {
      kind: "unsettled",
      message: "◑ 部分数据：当前版本尚未确定，暂时无法确认是否已是最新版本。",
    };
  }
  if (args.liveVersion === (args.pinned ?? null)) {
    return { kind: "current", message: "已是最新版本。" };
  }
  return { kind: "stale" };
}

export function Reader({
  book,
  startChapter,
  startOffset,
  onClose,
}: {
  book: Book;
  startChapter?: number;
  startOffset?: number;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [chapterIdx, setChapterIdx] = useState(startChapter ?? book.curChapter);
  const [showToc, setShowToc] = useState(false);
  const [fontSize, setFontSize] = useState(18);
  const [selection, setSelection] = useState<SelectionInfo | null>(null);
  const snippetOp = useOpNotice<SelectionInfo>();
  const positionOp = useOpNotice<ApiRequest<typeof api, "savePosition">>();
  const [versionStale, setVersionStale] = useState(false);
  const [snapshot, setSnapshot] = useState<DisplaySnapshot | null>(null);
  const [checkMsg, setCheckMsg] = useState<string | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const snippetKeyRef = useRef<string>(newRequestId());
  // Restore bookkeeping, keyed by `${generation}:${idx}` of the
  // DISPLAYED snapshot: a chapter is restored once per generation,
  // and a switch (new generation) restores afresh — at the top.
  const restoredFor = useRef<string>("");
  // The live version this reader session is actually reading. All
  // writes (position, snippets) carry it; the server refuses them
  // once the book's live version moves, so an old reader can never
  // stamp its selections with a new edition's provenance or
  // overwrite the new version's position.
  const pinnedVersionRef = useRef<string | null | undefined>(undefined);
  // Explicit-switch state (CMP-READ-001 P1): while a switch is in
  // flight, `awaitingRef` is set and `switchFromRef` holds the
  // version pinned before it, so a cached old-version response can
  // be told apart from the new version's first response. The
  // generation counts switches; snapshots carry it and restore
  // keys on it. snapshotRef mirrors the displayed snapshot for
  // scroll saves, which must name the DISPLAYED chapter, never
  // the requested one.
  const switchFromRef = useRef<string | null | undefined>(undefined);
  const awaitingRef = useRef(false);
  const generationRef = useRef(0);
  const snapshotRef = useRef<DisplaySnapshot | null>(null);
  // The chapter idx the in-flight switch targets (always 0:
  // a switch restarts from the beginning). Admission completes
  // the switch only on a response for this idx.
  const switchTargetRef = useRef(0);
  // `switching` stays true for the WHOLE unresolved attempt —
  // including the failed phase awaiting a retry — so navigation
  // and writes stay fenced until the new version actually lands.
  // `switchFailed` is the separate failure ledger: the target
  // chapter-0 request errored or came back forbidden.
  const [switching, setSwitching] = useState(false);
  const [switchFailed, setSwitchFailed] = useState(false);
  // L2.2: the Reader is this app's one true modal dialog — it
  // covers the whole screen while the page underneath stays
  // mounted. On open focus moves inside it, Tab / Shift+Tab are
  // trapped against a freshly queried control list (TOC, banners
  // and the selection bar come and go), Escape closes it, and on
  // close focus returns to the button that opened it — or, if that
  // button is gone, to the current bottom-nav tab.
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const container = dialogRef.current;
    if (!container) return;
    const trigger =
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body
        ? document.activeElement
        : null;
    focusDialogInitial(container);
    const onKeyDown = (e: KeyboardEvent) => {
      handleDialogKeyDown(e, container, document.activeElement, () =>
        onCloseRef.current(),
      );
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      restoreDialogFocus(trigger, () =>
        document.querySelector<HTMLElement>('nav [aria-current="page"]'),
      );
    };
  }, []);

  const chapter = useQuery({
    queryKey: ["chapter", book.id, chapterIdx],
    queryFn: () => api.getChapter({ bookId: book.id, idx: chapterIdx }),
  });

  // Display-snapshot admission: every chapter response is decided
  // by admitChapterResponse against the pin/switch state. Admitted
  // data (first load, same-version move, or the first
  // different-version response of an explicit switch) replaces the
  // snapshot as one unit; an old-version cache echo during a
  // switch is ignored wholesale; a different version outside a
  // switch only raises the stale banner — the displayed body/TOC/
  // label (and any selection made on them) stay exactly as they
  // were, never silently relabeled or mixed.
  useEffect(() => {
    const res = admitChapterResponse(
      {
        pinned: pinnedVersionRef.current,
        awaitingNewVersion: awaitingRef.current,
        switchFromVersion: switchFromRef.current,
        switchTargetIdx: switchTargetRef.current,
      },
      chapterIdx,
      generationRef.current,
      chapter.data,
    );
    if (res.kind === "admit") {
      pinnedVersionRef.current = res.pinned;
      snapshotRef.current = res.snapshot;
      if (awaitingRef.current) {
        awaitingRef.current = false;
        setSwitching(false);
        setSwitchFailed(false);
      }
      setSnapshot(res.snapshot);
    } else if (res.kind === "stale") {
      setVersionStale(true);
    }
    // "ignore" / "skip": display, pin and selection stay untouched.
  }, [chapter.data, chapterIdx]);

  // Switch-failure ledger: while a switch is unresolved, a
  // SETTLED failure of the target chapter-0 request — a query
  // error, or a response that came back forbidden — moves the
  // attempt into the failed phase. The display snapshot, the
  // pin and any selection draft are NOT touched; only the
  // phase changes, so the UI can say the switch failed and
  // offer a same-target retry. A fetch still in flight is not
  // a failure (the refetch after 切换/重试 passes through here).
  useEffect(() => {
    if (!awaitingRef.current || chapter.isFetching) return;
    if (chapter.isError || chapter.data?.forbidden === true) {
      setSwitchFailed(true);
    }
  }, [chapter.isError, chapter.isFetching, chapter.data]);

  // The switch phase, decided by the exported pure function:
  // loading / failed / done are separate from the display
  // snapshot, which the failure path never modifies.
  const switchPhase = resolveSwitchPhase({
    awaitingNewVersion: switching,
    targetFailed: switchFailed,
    switchCompleted: (snapshot?.generation ?? 0) > 0,
  });

  // Retry the SAME switch after a target-request failure: same
  // switchFromVersion, same generation (NOT advanced again),
  // same chapter-0 target — only that chapter-0 query is
  // invalidated, which re-issues its request. The pin is never
  // restored to the old version: writes stay blocked until the
  // new version's chapter 0 is admitted.
  const retrySwitch = () => {
    setSwitchFailed(false);
    void queryClient.invalidateQueries({
      queryKey: ["chapter", book.id, switchTargetRef.current],
    });
  };

  // "检查新版本" checks VERSION METADATA ONLY (getBookLiveVersion
  // reads one books row) — it never refetches body text. A version
  // different from the pin raises the switch banner; the same
  // version just confirms we're current.
  const checkVersion = useMutation({
    mutationFn: () => api.getBookLiveVersion({ bookId: book.id }),
    onSuccess: (res) => {
      // The verdict is decided by resolveVersionCheck: an
      // unsettled pin (e.g. mid-switch, where the body on
      // screen is still the OLD version) must never be
      // reported as "已是最新版本".
      const outcome = resolveVersionCheck({
        forbidden: res.forbidden,
        found: res.found,
        pinned: pinnedVersionRef.current,
        awaitingNewVersion: awaitingRef.current,
        liveVersion: res.liveVersion,
      });
      if (outcome.kind === "stale") {
        setCheckMsg(null);
        setVersionStale(true);
      } else {
        setCheckMsg(outcome.message);
      }
    },
    onError: () => setCheckMsg("⚠ 读取失败：版本信息本次没读到，正文仍是打开时的快照；再点「检查新版本」只是只读重试。"),
  });

  const safeHtml = useMemo(
    () => (snapshot?.found ? sanitizeChapterHtml(snapshot.html) : ""),
    [snapshot],
  );

  // L2.3: the debounced scroll save is a real write, so it gets
  // the same three states (a compact line under the header) — a
  // failed position save is never silent, a thrown failure can be
  // retried with the exact args, and a version conflict is
  // terminal (the stale banner is the next step, not a retry).
  const savePosition = useMutation({
    mutationFn: (args: ApiRequest<typeof api, "savePosition">) =>
      api.savePosition(args),
    onSuccess: (res) => {
      if (res.ok) {
        positionOp.saved("阅读位置已保存");
      } else if (res.status === "conflict") {
        setVersionStale(true);
        positionOp.failed("阅读位置未保存：书籍已有新版本，旧版本的位置不会写入新版本，原样重试仍会被拒绝——请按上方提示切换新版。");
      } else {
        positionOp.failed(rejectionText(res.status, "阅读位置保存失败。"));
      }
    },
    onError: (_e, args) =>
      positionOp.failed("阅读位置保存失败（正文不受影响，继续滚动也会再试）。", args),
  });

  // Restore the saved position once per displayed chapter PER
  // GENERATION (the snapshot is the authority on what's on
  // screen). The target comes from restoreTargetOffset: the
  // initial generation honors the start/book offsets; any
  // post-switch generation restores to the top.
  useEffect(() => {
    if (!snapshot?.found || !safeHtml) return;
    const key = `${snapshot.generation}:${snapshot.idx}`;
    if (restoredFor.current === key) return;
    restoredFor.current = key;
    const root = contentRef.current;
    if (!root) return;
    const target = restoreTargetOffset({
      generation: snapshot.generation,
      snapshotIdx: snapshot.idx,
      startChapter,
      startOffset,
      bookChapter: book.curChapter,
      bookOffset: book.curOffset,
    });
    if (target > 0) {
      const t = window.setTimeout(() => scrollToOffset(root, target), 60);
      return () => window.clearTimeout(t);
    }
    window.scrollTo({ top: 0 });
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot, safeHtml]);

  // Persist position as the owner scrolls (debounced). The saved
  // chapter is the DISPLAYED snapshot's idx (read through its ref
  // mirror), never the requested chapterIdx: while a chapter
  // request is still in flight the screen still shows the old
  // chapter, and its scroll position belongs to that chapter.
  useEffect(() => {
    let timer: number | undefined;
    const onScroll = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const root = contentRef.current;
        if (!root) return;
        // No settled pin, no write: during the explicit version
        // switch the pin is unset and awaiting is set until the
        // new version's first chapter lands — writes are allowed
        // only under a settled pin outside a switch.
        if (
          readerWritesBlocked({
            pinned: pinnedVersionRef.current,
            awaitingNewVersion: awaitingRef.current,
          })
        ) {
          return;
        }
        const snap = snapshotRef.current;
        if (!snap) return;
        savePosition.mutate({
          bookId: book.id,
          chapterIdx: snap.idx,
          charOffset: currentTopOffset(root),
          liveVersion: pinnedVersionRef.current ?? null,
        });
      }, 600);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("scroll", onScroll);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id]);

  const captureSelection = () => {
    const sel = window.getSelection();
    const root = contentRef.current;
    if (!sel || sel.isCollapsed || !root) {
      setSelection(null);
      return;
    }
    const text = sel.toString().trim();
    if (!text) {
      setSelection(null);
      return;
    }
    const range = sel.getRangeAt(0);
    if (!root.contains(range.startContainer)) {
      setSelection(null);
      return;
    }
    const pre = range.cloneRange();
    pre.selectNodeContents(root);
    pre.setEnd(range.startContainer, range.startOffset);
    // Bind the selection to the DISPLAY snapshot it was made on
    // (idx / title / pinned version frozen now). Without a display
    // snapshot there is nothing truthful to bind to — no capture.
    const bound = captureSelectionBinding(
      snapshotRef.current,
      text,
      pre.toString().length,
    );
    if (!bound) {
      setSelection(null);
      return;
    }
    setSelection(bound);
    snippetOp.clear();
  };

  const saveSnippet = useMutation({
    // The payload comes ONLY from the capture-time binding
    // (snippetSavePayload): the chapter the text was selected in,
    // even if a later chapter was requested or has since landed.
    mutationFn: (sel: SelectionInfo) =>
      api.createSnippet(snippetSavePayload(book.id, snippetKeyRef.current, sel)),
    onSuccess: (res) => {
      if (!res.ok && res.status === "conflict") {
        // The live version moved under this reader: the selection
        // stays on screen (never silently re-stamped), and the
        // banner offers the explicit switch to the new version.
        // Terminal for this selection — no same-args retry.
        setVersionStale(true);
        snippetOp.failed("书籍已有新版本，这段选文属于旧版本，未保存，原样重试仍会被拒绝。你可以先复制留底，再切换新版。");
        return;
      }
      if (res.ok) {
        snippetOp.saved(res.status === "replayed" ? "这句已经存过了，没有重复存。" : "已存为片段");
        setSelection(null);
        window.getSelection()?.removeAllRanges();
        snippetKeyRef.current = newRequestId();
        void queryClient.invalidateQueries({ queryKey: ["library"] });
      } else {
        if (res.status === "deleted") snippetKeyRef.current = newRequestId();
        snippetOp.failed(rejectionText(res.status, "保存失败，选文还在。"));
      }
    },
    onError: (_e, sel) => snippetOp.failed("保存失败，选文还在下面。", sel),
  });

  const toc = snapshot?.toc ?? [];
  // L2.4: a forbidden chapter response outside a switch is its own
  // state — body, TOC and selection bar are not rendered under it.
  // (During a switch the existing P1 machine owns the outcome:
  // switch-failed, display kept, plus the ⛔ note below.)
  const chapterForbidden = chapter.data?.forbidden === true && !switching;
  // Title and chapter counter describe the DISPLAYED snapshot,
  // not the requested chapter: while a chapter request is in
  // flight the screen still shows the snapshot's chapter.
  const chapterTitle =
    snapshot?.title ??
    toc.find((t) => t.idx === snapshot?.idx)?.title ??
    "";

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={`阅读器：《${book.title}》`}
      tabIndex={-1}
      className="fixed inset-0 z-40 overflow-y-auto bg-[var(--bg)]"
    >
      <div className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg)]/95 pt-safe">
        <div className="mx-auto flex max-w-2xl items-center gap-2 px-4 py-2">
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭阅读器"
            className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm"
          >
            ← 返回
          </button>
          <button
            type="button"
            onClick={() => setShowToc((v) => !v)}
            aria-label="目录"
            aria-expanded={showToc}
            className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm"
          >
            目录
          </button>
          <button
            type="button"
            disabled={checkVersion.isPending}
            onClick={() => {
              setCheckMsg(null);
              checkVersion.mutate();
            }}
            aria-label="检查新版本"
            className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm disabled:opacity-40"
          >
            {checkVersion.isPending ? "◐ 检查中…" : "检查新版本"}
          </button>
          <div className="ml-auto flex items-center gap-1" role="group" aria-label="字号">
            <button
              type="button"
              aria-label="减小字号"
              onClick={() => setFontSize((s) => Math.max(15, s - 1))}
              className="rounded-lg border border-[var(--border)] px-2.5 py-1.5 text-sm"
            >
              A-
            </button>
            <button
              type="button"
              aria-label="增大字号"
              onClick={() => setFontSize((s) => Math.min(24, s + 1))}
              className="rounded-lg border border-[var(--border)] px-2.5 py-1.5 text-sm"
            >
              A+
            </button>
          </div>
        </div>
        {checkMsg && (
          <p
            role="status"
            className="mx-auto max-w-2xl border-t border-[var(--border)] px-4 py-1.5 text-xs text-[var(--dim)]"
          >
            {checkMsg}
          </p>
        )}
        {(positionOp.notice || savePosition.isPending) && (
          <div className="mx-auto max-w-2xl border-t border-[var(--border)] px-4 pb-1.5">
            <MutationStatus
              notice={positionOp.notice}
              pending={savePosition.isPending}
              pendingText="正在保存阅读位置…"
              onRetry={retryHandler(positionOp, (v) => savePosition.mutate(v))}
            />
          </div>
        )}
        {showToc && !chapterForbidden && (
          <nav aria-label="章节目录" className="max-h-64 overflow-y-auto border-t border-[var(--border)]">
            <ul className="mx-auto max-w-2xl px-4 py-2">
              {toc.length === 0 && (
                <li>
                  <ReadState kind={snapshot ? "partial" : "loading"} compact title={snapshot ? "目录为空：这本书没有已保存章节" : "目录随正文一起读取，尚未读到"} detail={snapshot ? "正文缺失或未导入，不是目录筛选无结果。" : undefined} />
                </li>
              )}
              {toc.map((t) => (
                <li key={t.idx}>
                  <button
                    type="button"
                    disabled={versionStale || switching}
                    onClick={() => {
                      // While stale, chapter jumps are refused
                      // outright: a new-version chapter must never
                      // be spliced onto the pinned old token.
                      // While a switch attempt is unresolved
                      // (loading or failed-awaiting-retry),
                      // navigation is fenced too: it must not
                      // move the request off the switch's
                      // chapter-0 target.
                      if (versionStale || switching) return;
                      setChapterIdx(t.idx);
                      restoredFor.current = "";
                      setShowToc(false);
                    }}
                    aria-current={t.idx === chapterIdx ? "true" : undefined}
                    className={`block w-full truncate py-2 text-left text-sm disabled:opacity-40 ${
                      t.idx === chapterIdx
                        ? "font-semibold text-[var(--accent)]"
                        : "text-[var(--text)]"
                    }`}
                  >
                    {t.idx === chapterIdx ? "● " : "○ "}
                    {t.title}
                  </button>
                </li>
              ))}
            </ul>
          </nav>
        )}
      </div>

      <main className="mx-auto max-w-2xl px-5 pb-40 pt-6">
        {versionStale && (
          <div role="alert" className="mb-4 rounded-xl border border-[var(--accent)] px-4 py-3">
            <p className="text-sm font-medium">◔ 旧数据 · ▲ 书籍已有新版本</p>
            <p className="mt-1 text-sm text-[var(--dim)]">
              你正在读的是旧版本正文；已经保存的片段和批注仍按旧版本出处保留，不会被改成新版本。
              旧版本的选文和阅读位置不会写入新版本。旧版后续章节已不可用，可保留当前选文后切换新版。
            </p>
            <button
              type="button"
              onClick={() => {
                // The explicit switch: ONE wholesale move into a
                // verifiable awaiting state — the pre-switch pin is
                // recorded (switchFromVersion) so cached
                // old-version responses can be recognized and
                // ignored, the pin is unset, the generation
                // advances (old start/book offsets no longer
                // restore), the target resets to chapter 0 and the
                // new version's chapter 0 is fetched fresh. The
                // current display stays on screen until the new
                // version's first response is admitted; writes stay
                // blocked until then (pin unset + awaiting set).
                switchFromRef.current = pinnedVersionRef.current;
                awaitingRef.current = true;
                setSwitching(true);
                setSwitchFailed(false);
                switchTargetRef.current = 0;
                pinnedVersionRef.current = undefined;
                generationRef.current += 1;
                setVersionStale(false);
                // A held selection draft is KEPT across the
                // switch attempt: it stays bound to the version
                // it was captured in, writes stay blocked until
                // the switch completes, and a failed switch must
                // not silently throw the owner's draft away.
                setChapterIdx(0);
                restoredFor.current = "";
                void queryClient.invalidateQueries({ queryKey: ["chapter", book.id] });
                void queryClient.invalidateQueries({ queryKey: ["library"] });
              }}
              className="mt-2 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)]"
            >
              切换新版，从头阅读
            </button>
          </div>
        )}
        <p className="text-xs text-[var(--dim)]">
          《{book.title}》
          {snapshot?.versionLabel ? ` · ${snapshot.versionLabel}` : ""}
        </p>
        <h2 className="font-serif-book mt-1 text-xl font-semibold">{chapterTitle}</h2>
        <Provenance
          title="正文、章数、版本与阅读位置"
          lines={[
            "【原始记录】正文是导入时净化后存下的 live 章节（脚本、样式、图片、远程引用已去掉，显示前再净化一次），不是原 EPUB 逐字复刻；章名取导入时的目录或首个标题，目录里无章名时显示「第 N 节」。正文、目录、版本标记与版本标签来自同一次一致读取。",
            "【派生值】第 M / N 章：M = 当前显示章节存下的 0 起序号 + 1，N = live 章节行数；序号若有缺口 M 可能不等于目录中的第几项，代码不重排。没有全书字数或页数口径，所以不显示阅读百分比。这一章没有存入正文、加载失败仍显示之前内容等状态都用文字明说。",
            "【派生值】检查新版本：只比对打开时固定的 live 版本标记与服务端当前标记——相等说已是最新（两侧都未记录标记时代码也判相等，那不证明版本相同），不同提示新版本，切换未完成/版本未定/读不到时分别明说无法确认。版本标签在当前导入流程里是文件名，旧记录来历未记录/无法确认。",
            "阅读位置是估计的【派生值】：滚动停下 600 毫秒后，以视口顶部下 90 像素处为界，章内字符位置 = 之前文本节点字数 + floor(当前节点字数 × 该节点已滚过比例)，不是精确到字的阅读点；只在版本已定且不在切换中时保存。字号是【自设值】15–24（默认 18），只在本阅读器内存里、不持久化。打开阅读器不产生阅读记录。",
          ]}
          missing={[
            ...(snapshot == null ? ["章节尚未加载出快照"] : !snapshot.found ? ["这一章没有存入正文"] : []),
            ...(toc.length === 0 ? ["目录为空"] : []),
            ...(snapshot != null && snapshot.versionLabel == null ? ["版本标签未记录"] : []),
            ...(chapterTitle === "" ? ["章名未记录"] : []),
          ]}
        />
        {switchPhase === "switching" && (
          <p role="status" className="mt-3 text-sm text-[var(--dim)]">
            正在加载新版本…上方仍是切换前显示的内容，加载完成前不会保存阅读位置或片段。
          </p>
        )}
        {switchPhase === "switch-failed" && (
          <div role="alert" className="mt-3 rounded-xl border border-[var(--accent2)] px-4 py-3">
            <p className="text-sm font-medium">▲ 新版本切换失败</p>
            <p className="mt-1 text-sm text-[var(--dim)]">
              新版本第 1 章没有加载成功，上方仍是切换前显示的内容；已有的选文草稿会保留在这里，
              切换完成前仍不会保存阅读位置或片段。可以重试切换——仍从第 1 章开始，不会改动当前内容。
            </p>
            {chapter.data?.forbidden === true && (
              <p className="mt-1 text-sm text-[var(--dim)]">⛔ 无权限：新版本的请求未通过所有者校验，所以没有返回正文；以所有者身份打开后再重试。</p>
            )}
            <button
              type="button"
              onClick={retrySwitch}
              className="mt-2 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)]"
            >
              重试切换
            </button>
          </div>
        )}
        {chapterForbidden && (
          <ReadState
            kind="forbidden"
            title="当前身份无权读取这本书的正文"
            detail="服务端没有返回正文、目录或版本——这不是空章，也不是读取失败。正文与选文栏不渲染；以所有者身份打开后再读。"
          />
        )}
        {!switching && !chapterForbidden && chapter.isError && (
          <ReadState
            kind="error"
            title={`《${book.title}》第 ${chapterIdx + 1} 章本次没有读成功`}
            detail={snapshot ? "下方保留之前读到的内容，明示为旧快照、不是这一章的本次结果；这一章是否存在无法判断。" : "手上没有之前的正文可显示。这不是空章：不能判断这一章有没有正文。失败的具体原因未记录在本页。"}
            actions={[{ label: chapter.isFetching ? "◐ 正在重新读取这一章…" : "↻ 只读重试：重新读取这一章", onClick: () => void queryClient.invalidateQueries({ queryKey: ["chapter", book.id, chapterIdx] }), disabled: chapter.isFetching }]}
          />
        )}
        {chapter.isPending && !snapshot && !chapterForbidden && (
          <ReadState kind="loading" title={`正在读取《${book.title}》第 ${chapterIdx + 1} 章与目录`} detail="读到之前不显示空章，也不把章数写成 0。" />
        )}
        {!switching && !chapterForbidden && chapter.isFetching && snapshot && chapterIdx !== snapshot.idx && (
          <ReadState kind="loading" compact title={`正在读取第 ${chapterIdx + 1} 章`} detail={`下方仍是第 ${snapshot.idx + 1} 章的旧快照，读完才会替换。`} />
        )}
        {snapshot && !snapshot.found && !chapterForbidden && (
          <ReadState
            kind="partial"
            title={toc.length > 0 ? `第 ${snapshot.idx + 1} 章没有存入正文（目录共 ${toc.length} 章）` : "这本书没有已保存正文"}
            detail={toc.length > 0 ? "目录在、这一章缺——可能是章节序号缺口或位置超出正文；可从目录选其他章，不把缺章当成整本书为空。" : "读取成功但没有章节行：可能未导入、导入未完成或失败、正文缺失，或这本书已被删除，本次响应无法区分；回书单看这本书的导入状态。"}
          />
        )}
        {snapshot?.found && safeHtml.trim() === "" && !chapterForbidden && (
          <ReadState kind="partial" title="这一章的正文是空的或净化后无可显示内容" detail="章节行在、内容缺——可能是空章或损坏数据，不冒充还没有数据；可从目录选其他章，或回书单重新导入。" />
        )}
        {snapshot?.found && safeHtml.trim() !== "" && !chapterForbidden && (
          <div
            ref={contentRef}
            role="document"
            aria-label="章节正文"
            onMouseUp={captureSelection}
            onTouchEnd={() => window.setTimeout(captureSelection, 50)}
            className="font-serif-book mt-4 leading-loose text-[var(--text)] [&_p]:mb-4 [&_h1]:mb-4 [&_h1]:mt-6 [&_h1]:text-2xl [&_h1]:font-bold [&_h2]:mb-3 [&_h2]:mt-6 [&_h2]:text-xl [&_h2]:font-bold [&_h3]:mb-3 [&_h3]:mt-5 [&_h3]:text-lg [&_h3]:font-semibold [&_blockquote]:my-4 [&_blockquote]:border-l-2 [&_blockquote]:border-[var(--border)] [&_blockquote]:pl-4 [&_blockquote]:text-[var(--dim)] [&_ul]:mb-4 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:mb-4 [&_ol]:list-decimal [&_ol]:pl-6 [&_li]:mb-1"
            style={{ fontSize }}
            dangerouslySetInnerHTML={{ __html: safeHtml }}
          />
        )}
        <div className="mt-10 flex items-center justify-between">
          <button
            type="button"
            disabled={versionStale || switching || chapterIdx <= 0}
            onClick={() => {
              if (versionStale || switching) return;
              setChapterIdx(chapterIdx - 1);
              restoredFor.current = "";
            }}
            className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm disabled:opacity-40"
          >
            ← 上一章
          </button>
          <span className="text-xs text-[var(--dim)]">
            第 {(snapshot?.idx ?? chapterIdx) + 1} / {toc.length || "—"} 章
          </span>
          <button
            type="button"
            disabled={versionStale || switching || toc.length === 0 || chapterIdx >= toc.length - 1}
            onClick={() => {
              if (versionStale || switching) return;
              setChapterIdx(chapterIdx + 1);
              restoredFor.current = "";
            }}
            className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm disabled:opacity-40"
          >
            下一章 →
          </button>
        </div>
      </main>

      {selection && !chapterForbidden && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-[var(--border)] bg-[var(--surface)] pb-safe">
          <div className="mx-auto max-w-2xl px-4 py-3">
            <p className="font-serif-book line-clamp-2 text-sm text-[var(--dim)]">
              「{selection.text}」
            </p>
            <p className="mt-1 text-xs text-[var(--dim)]">
              出处：第 {selection.chapterIdx + 1} 章
              {selection.chapterLabel ? ` · ${selection.chapterLabel}` : ""}
              （按选文时显示的章节保存）· 选文尚未保存，点下方按钮才写入
            </p>
            <MutationStatus
              notice={snippetOp.notice}
              pending={saveSnippet.isPending}
              pendingText="正在存为片段…"
              onRetry={retryHandler(snippetOp, (v) => saveSnippet.mutate(v))}
            />
            <Provenance
              title="选文出处"
              lines={[
                "【原始记录】选文是你选中的文字去首尾空白后的样子（上方只显示前两行）；出处章节与版本在选文那一刻按当时显示的快照固定，之后翻章不改指。章内字符位置 = 选区起点之前的文本长度，去空白不回改这个位置。",
                "保存时服务端按 live 版本校验并快照书名/版本标签；版本已变则拒绝并保留选文，不冒充新版本出处。",
              ]}
              missing={[
                ...(selection.chapterLabel == null ? ["章名未记录"] : []),
              ]}
            />
            {switching && (
              <p role="status" className="mt-1 text-xs text-[var(--dim)]">
                {switchPhase === "switch-failed"
                  ? "新版本切换失败、尚未完成，切换完成前不能保存；选文会保留在这里。"
                  : "正在切换新版本，切换完成前不能保存；选文会保留在这里。"}
              </p>
            )}
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                disabled={saveSnippet.isPending || switching}
                onClick={() => {
                  // Belt and braces with the disabled state: a
                  // snippet save never fires while a switch is in
                  // flight (pin unset + awaiting set).
                  if (
                    readerWritesBlocked({
                      pinned: pinnedVersionRef.current,
                      awaitingNewVersion: awaitingRef.current,
                    })
                  ) {
                    return;
                  }
                  saveSnippet.mutate(selection);
                }}
                className="flex-1 rounded-lg bg-[var(--accent)] px-4 py-2.5 text-sm font-medium text-[var(--on-accent)] disabled:opacity-40"
              >
                {saveSnippet.isPending ? "◐ 保存中…" : "存为片段"}
              </button>
              <button
                type="button"
                onClick={() => setSelection(null)}
                className="rounded-lg border border-[var(--border)] px-4 py-2.5 text-sm"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}
      {snippetOp.notice && !selection && (
        <div
          role="status"
          className="fixed inset-x-0 bottom-6 z-20 mx-auto w-fit max-w-[90%] rounded-full bg-[var(--text)] px-4 py-2 text-sm text-[var(--bg)]"
        >
          {snippetOp.notice.state === "error" ? "⚠ " : "✓ "}
          {snippetOp.notice.text}
        </div>
      )}
    </div>
  );
}

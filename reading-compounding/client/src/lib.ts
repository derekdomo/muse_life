import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import type { ApiResponse } from "./api";
import type { api } from "./api";

export type Library = ApiResponse<typeof api, "getLibrary">;
export type Dashboard = ApiResponse<typeof api, "getDashboard">;
export type Book = Library["books"][number];
export type Session = Library["sessions"][number];
export type Snippet = Library["snippets"][number];
export type Card = Library["cards"][number];
export type Reuse = Library["reuses"][number];

// One requestId per save intent. A form keeps its key while it is open,
// so a double-tap or a retried request replays instead of duplicating;
// the key rotates only after a successful save (a genuinely new save).
export function newRequestId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export const BOOK_STATUS_LABEL: Record<Book["status"], string> = {
  want: "○ 想读",
  reading: "● 在读",
  done: "✓ 读完",
};

export const BOOK_SOURCE_LABEL: Record<Book["source"], string> = {
  owner: "自选",
  claude: "Muse 推荐",
};

export const IMPORT_STATUS_LABEL: Record<Book["importStatus"], string> = {
  none: "未导入",
  pending: "待导入",
  processing: "处理中…",
  failed: "▲ 导入失败",
  ready: "✓ 可读",
};

export const SNIPPET_SOURCE_LABEL: Record<Snippet["source"], string> = {
  reader: "阅读器划线",
  paste: "粘贴",
  ocr: "截图 OCR",
  chat: "聊天沉淀",
};

// Snippet ↔ book live-version tri-state (CMP-READ-001), shared by
// the snippets list and Home's 片刻回味 so both surfaces judge the
// SAME snippet identically: the two versions are comparable ONLY
// when both sides recorded a live-version token — equal is "same",
// different is "replaced", and a missing token on either side is
// "unknown" (never guessed, never backfilled).
export function snippetVersionState(
  snippet: { liveGen: string | null },
  book: { liveGen: string | null },
): "same" | "replaced" | "unknown" {
  if (snippet.liveGen != null && book.liveGen != null) {
    return snippet.liveGen === book.liveGen ? "same" : "replaced";
  }
  return "unknown";
}

export function sourceLabelOf(s: Snippet): string {
  const parts = [`《${s.bookTitle}》`];
  if (s.versionLabel) parts.push(s.versionLabel);
  parts.push(s.chapterLabel ?? "章节不详");
  return parts.join(" · ");
}

export function fmtMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} 分钟`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `${h} 小时 ${m} 分` : `${h} 小时`;
}

// L2.3: these are TERMINAL business rejections — the server would
// refuse the identical call again (stale version / same save key
// with different content, tombstoned key, missing row, forbidden),
// so no same-args retry button is offered for them; each text says
// why and names the correct next step. Keyed create forms rotate to
// a fresh save key on conflict/deleted (see the call sites), so
// pressing the form's own save button again stores the kept input
// as a NEW row without overwriting or resurrecting the old one.
export function statusMessage(status: string): string | null {
  switch (status) {
    case "conflict":
      return "内容有冲突：这条记录已被更新，或同一保存键已存下不同内容；你的输入还保留在表单里，没有被覆盖。原样重试会被服务端再次拒绝，所以没有原样重试按钮——请核对最新内容后，再用表单的保存按钮提交（新建类已换新保存键，会另存一条，不覆盖先前那条）。";
    case "deleted":
      return "这条记录已被删除，无法再保存到它上面，原保存键也已作废，所以没有原样重试按钮。输入还保留着；新建类已换新保存键，再点保存会另存一条新的，不会复活已删除的那条。";
    case "notFound":
      return "找不到这条记录（可能已被删除），原样重试仍会找不到，所以没有原样重试按钮。输入还保留着，请刷新列表确认现状后再决定。";
    case "refused":
      return "当前身份无权写入（仅所有者可用），原样重试仍会被拒绝，所以没有原样重试按钮。输入还保留着，请以所有者身份打开后再提交。";
    default:
      return null;
  }
}

// Form input limits read from the server request schemas at build time.
export const FIELDS = actionFields<typeof Actions>();

// L0.5: the ONLY error type whose message may be shown to the user.
// It is thrown exclusively with fixed category strings authored in
// this app (EPUB parse categories, import/OCR steps) — never with
// file content, a local path, or an upstream error. Every other
// thrown value is discarded whole at the catch site and replaced
// with a fixed category.
export class FixedFailureError extends Error {}
export function fixedFailureText(error: unknown, fallback: string): string {
  return error instanceof FixedFailureError ? error.message : fallback;
}

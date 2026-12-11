import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { fileToBase64 } from "@hatch/space-sdk/client";
import { api, type ApiRequest } from "./api";
import { MutationStatus, rejectionText, retryHandler, useOpNotice, type MutationNotice } from "./MutationStatus";
import { parseEpub } from "./epub";
import { Provenance } from "./Provenance";
import { ReadState } from "./ReadStates";
import {
BOOK_SOURCE_LABEL,
BOOK_STATUS_LABEL,
IMPORT_STATUS_LABEL,
FIELDS,
FixedFailureError,
fixedFailureText,
fmtMinutes,
newRequestId,
type Book,
type Library,
} from "./lib";

const inputCls =
  "w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[15px]";
const labelCls = "block text-sm font-medium mb-1";

function BookCard({
  book,
  onOpenReader,
  onImportFile,
  importing,
  onDeleted,
}: {
  book: Book;
  onOpenReader: (book: Book) => void;
  onImportFile: (book: Book) => void;
  importing: boolean;
  // L2.3: the delete success notice lives in the parent list —
  // this card unmounts on the refetch that confirms the delete.
  onDeleted: (text: string) => void;
}) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [title, setTitle] = useState(book.title);
  const [author, setAuthor] = useState(book.author ?? "");
  const [status, setStatus] = useState<Book["status"]>(book.status);
  const [note, setNote] = useState(book.note ?? "");
  const [progressValue, setProgressValue] = useState(
    book.progressValue != null ? String(book.progressValue) : "",
  );
  const [progressUnit, setProgressUnit] = useState<"page" | "chapter">(
    book.progressUnit ?? "page",
  );
  const saveOp = useOpNotice<ApiRequest<typeof api, "updateBook">>();
  const deleteOp = useOpNotice<number>();

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["library"] });
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  };

  // Live-copy readability is separate from import-task state
  // (CMP-READ-IMPORT-001 live-copy slice): a complete saved copy
  // (live chapters present) stays readable while a newer import is
  // processing or after it failed — the import status alone never
  // gates the read entry.
  const hasLiveCopy = book.chapterCount > 0;
  const importInProgress = book.importStatus === "processing";
  const importFailed = book.importStatus === "failed";

  const save = useMutation({
    mutationFn: (args: ApiRequest<typeof api, "updateBook">) => api.updateBook(args),
    onSuccess: (res) => {
      if (res.ok) {
        setEditing(false);
        saveOp.saved("这本书的修改已保存");
        invalidate();
      } else {
        if (res.status === "conflict") invalidate();
        saveOp.failed(rejectionText(res.status, "保存失败，输入还在。"));
      }
    },
    onError: (_e, args) => saveOp.failed("保存失败，输入还在。", args),
  });

  const del = useMutation({
    mutationFn: (id: number) => api.deleteBook({ id }),
    onSuccess: (res) => {
      if (res.ok) {
        onDeleted("这本书已删除");
        invalidate();
      } else deleteOp.failed(rejectionText(res.status, "删除失败，这本书还在。"));
    },
    onError: (_e, id) => deleteOp.failed("删除失败，这本书还在。", id),
  });

  return (
    <article className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-serif-book text-lg font-semibold leading-snug">
            《{book.title}》
          </h3>
          <p className="mt-0.5 text-sm text-[var(--dim)]">
            {book.author ? `${book.author} · ` : ""}
            {BOOK_SOURCE_LABEL[book.source]}
            {book.versionLabel ? ` · ${book.versionLabel}` : ""}
          </p>
        </div>
        <span className="shrink-0 rounded-full border border-[var(--border)] px-2 py-0.5 text-xs">
          {BOOK_STATUS_LABEL[book.status]}
        </span>
      </div>
      <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--dim)]">
        {hasLiveCopy ? (
          <span>
            已保存版本：共 {book.chapterCount} 章
            {book.versionLabel ? ` · ${book.versionLabel}` : ""}
          </span>
        ) : (
          <span>导入状态：{IMPORT_STATUS_LABEL[book.importStatus]}</span>
        )}
        {book.progressValue != null ? (
          <span>
            进度：读到第 {book.progressValue} {book.progressUnit === "chapter" ? "章" : "页"}
            {book.progressUnit == null ? "（单位未记录，「页」只是显示默认）" : ""}
          </span>
        ) : (
          <span>自设进度未填（未知，不按 0）</span>
        )}
        {hasLiveCopy && (
          <span>
            上次读到：第 {book.curChapter + 1} 章
          </span>
        )}
      </p>
      {hasLiveCopy && importInProgress && (
        <p className="mt-1 text-xs text-[var(--dim)]">
          新版本正在导入
          {book.pendingVersionLabel ? `：${book.pendingVersionLabel}` : ""}
          ，导入完成前仍读已保存版本。
        </p>
      )}
      {hasLiveCopy && importFailed && (
        <p className="mt-1 text-xs text-[var(--dim)]">
          新版本未替换成功，旧版本仍可用
          {book.pendingVersionLabel ? `（未导入：${book.pendingVersionLabel}）` : ""}。
        </p>
      )}
      {importFailed && book.importError && (
        <p className="mt-1 text-xs text-[var(--accent2)]">▲ 失败原因：{book.importError}</p>
      )}
      {/* L2.4: a missing / unfinished / failed / inconsistent body
          is partial data or an import state — never "还没有数据". */}
      {!hasLiveCopy && book.importStatus === "none" && (
        <ReadState kind="partial" compact title="仅书单条目，无正文" detail="书目在、全文缺：不能在应用内阅读或定位片段；这不代表没读过这本书。" />
      )}
      {!hasLiveCopy && book.importStatus === "pending" && (
        <ReadState kind="partial" compact title="待导入，正文尚未进来" detail="书目在、全文缺：导入 EPUB 后才可阅读；阅读进度只能看自设进度。" />
      )}
      {!hasLiveCopy && importInProgress && (
        <ReadState kind="loading" compact title="导入未完成（服务端记录为处理中）" detail="本页没有这次导入的进度或开始时间，无法确认它是否仍在进行还是中途停住；目前无可读正文，不把未完成当成空书。" />
      )}
      {!hasLiveCopy && importFailed && (
        <ReadState kind="partial" compact title="导入失败，无可读正文" detail={book.importError ? "失败类别见上方；书目保留，可用下方「重试导入」换一代重来。" : "失败原因未记录；书目保留，可用下方「重试导入」换一代重来。"} />
      )}
      {!hasLiveCopy && book.importStatus === "ready" && (
        <ReadState kind="partial" compact title="记录不一致：状态为可读，但没有正文章节" detail="正文可能缺失或损坏，无法阅读；不把损坏当成还没有数据，可重新导入 EPUB。" />
      )}
      {hasLiveCopy && book.curChapter >= book.chapterCount && (
        <ReadState kind="partial" compact title={`上次位置（第 ${book.curChapter + 1} 章）超出当前正文（共 ${book.chapterCount} 章）`} detail="位置与正文对不上，打开后那一章可能没有正文；代码不钳制也不猜你读到哪。" />
      )}
      {book.note && <p className="mt-2 text-sm leading-relaxed">{book.note}</p>}
      <Provenance
        title="这本书的状态与进度"
        lines={[
          "【自设值】想读/在读/读完、自选/Muse 推荐与备注都是记账时设定的（想读同时是【计划值】式的意向，不代表已读）；状态用 ○/●/✓ 加文字表示，不只靠颜色。书名/作者是【原始记录】：导入新书时取 EPUB 元数据（无书名时用去掉 .epub 的文件名），之后可编辑，代码未记录每个字段的来历。",
          "【派生值】共 N 章 = 本书当前 live 正文章节行数（大于 0 即视为有已保存版本，可读性只看它、不看导入状态）；上次读到第 M 章 = 存下的 0 起章节序号 + 1，代码不把它钳制在总章数内，章内字符位置不在卡上显示。版本标签在当前导入流程里是 EPUB 文件名，旧记录的标签来历未记录/无法确认；待导入/失败的新版本标签与 live 标签分开存。",
          "【自设值】进度是你填的数值与单位（页/章）原样显示，阅读记录里报的进度也会改写它；没有总页数记录，所以从不算百分比。进度有值而单位未记录时，界面按「页」显示——那是显示默认、不是确认过的单位。导入状态与失败原因（固定类别文字）是导入流程写下的【原始记录】。",
        ]}
        missing={[
          ...(book.author == null ? ["作者未记录"] : []),
          ...(book.chapterCount === 0 ? ["无已保存正文"] : []),
          ...(book.versionLabel == null ? ["live 版本标签未记录"] : []),
          ...(book.liveGen == null ? ["live 版本标记未记录"] : []),
          ...(book.progressValue == null ? ["自设进度未填"] : book.progressUnit == null ? ["进度单位未记录（按页显示）"] : []),
          ...(book.importStatus === "failed" && book.importError == null ? ["导入失败但原因未记录"] : []),
        ]}
      />

      {editing ? (
        <div className="mt-3 space-y-3 border-t border-[var(--border)] pt-3">
          <div>
            <label htmlFor={`bt-${book.id}`} className={labelCls}>书名</label>
            <input {...FIELDS.updateBook.title} id={`bt-${book.id}`} value={title} onChange={(e) => setTitle(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label htmlFor={`ba-${book.id}`} className={labelCls}>作者（可空）</label>
            <input {...FIELDS.updateBook.author} id={`ba-${book.id}`} value={author} onChange={(e) => setAuthor(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label htmlFor={`bs-${book.id}`} className={labelCls}>状态</label>
            <select
              id={`bs-${book.id}`}
              value={status}
              onChange={(e) => setStatus(e.target.value as Book["status"])}
              className={inputCls}
            >
              <option value="want">○ 想读</option>
              <option value="reading">● 在读</option>
              <option value="done">✓ 读完</option>
            </select>
          </div>
          <div className="flex gap-2">
            <div className="flex-1">
              <label htmlFor={`bp-${book.id}`} className={labelCls}>进度（可空，不填百分比）</label>
              <input
                {...FIELDS.updateBook.progressValue} id={`bp-${book.id}`}
                inputMode="numeric"
                value={progressValue}
                onChange={(e) => setProgressValue(e.target.value)}
                placeholder="如 128"
                className={inputCls}
              />
            </div>
            <div>
              <label htmlFor={`bu-${book.id}`} className={labelCls}>单位</label>
              <select
                id={`bu-${book.id}`}
                value={progressUnit}
                onChange={(e) => setProgressUnit(e.target.value as "page" | "chapter")}
                className={inputCls}
              >
                <option value="page">页</option>
                <option value="chapter">章</option>
              </select>
            </div>
          </div>
          <div>
            <label htmlFor={`bn-${book.id}`} className={labelCls}>备注（可空）</label>
            <textarea {...FIELDS.updateBook.note} id={`bn-${book.id}`} value={note} onChange={(e) => setNote(e.target.value)} rows={2} className={inputCls} />
          </div>
          <MutationStatus
            notice={saveOp.notice}
            pending={save.isPending}
            pendingText="正在保存这本书的修改…"
            onRetry={retryHandler(saveOp, (v) => save.mutate(v))}
          />
          <div className="flex gap-2">
            <button
              type="button"
              disabled={save.isPending || !title.trim()}
              onClick={() =>
                save.mutate({
                  id: book.id,
                  version: book.version,
                  title: title.trim(),
                  author: author.trim() || null,
                  status,
                  note: note.trim() || null,
                  progressValue: progressValue.trim() === "" ? null : Number(progressValue),
                  progressUnit: progressValue.trim() === "" ? null : progressUnit,
                })
              }
              className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50"
            >
              {save.isPending ? "◐ 保存中…" : "保存"}
            </button>
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm"
            >
              取消
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          {hasLiveCopy && (
            <button
              type="button"
              onClick={() => onOpenReader(book)}
              className="rounded-lg bg-[var(--accent)] px-3 py-2 text-sm font-medium text-[var(--on-accent)]"
            >
              {importInProgress || importFailed ? "继续阅读已保存版本" : "打开阅读"}
            </button>
          )}
          {!importInProgress &&
            (hasLiveCopy
              ? importFailed || book.importStatus === "ready"
              : book.importStatus === "pending" ||
                book.importStatus === "failed" ||
                book.importStatus === "none") && (
              <button
                type="button"
                disabled={importing}
                onClick={() => onImportFile(book)}
                className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm disabled:opacity-50"
              >
                {hasLiveCopy
                  ? importFailed
                    ? "重试新版本"
                    : "导入新版本"
                  : importFailed
                    ? "重试导入"
                    : "导入 EPUB"}
              </button>
            )}
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm"
          >
            编辑
          </button>
          {confirmDelete ? (
            <button
              type="button"
              disabled={del.isPending}
              onClick={() => del.mutate(book.id)}
              className="rounded-lg bg-[var(--accent2)] px-3 py-2 text-sm font-medium text-white"
            >
              {del.isPending ? "◐ 正在删除…" : "确认删除这本书？"}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm text-[var(--dim)]"
            >
              删除
            </button>
          )}
        </div>
      )}
      {!editing && (
        <>
          <MutationStatus notice={saveOp.notice} />
          <MutationStatus
            notice={deleteOp.notice}
            pending={del.isPending}
            pendingText="正在删除这本书…"
            onRetry={retryHandler(deleteOp, (v) => del.mutate(v))}
          />
        </>
      )}
    </article>
  );
}

export function Books({
  library,
  onOpenReader,
}: {
  library: Library;
  onOpenReader: (book: Book) => void;
}) {
  const queryClient = useQueryClient();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const importTargetRef = useRef<Book | null>(null);
  const addKeyRef = useRef<string>(newRequestId());
  const logKeyRef = useRef<string>(newRequestId());

  const [importPhase, setImportPhase] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importNote, setImportNote] = useState<string | null>(null);
  // L2.3: a mid-import warning (original file not stored) is kept
  // apart from a failed import; the failed file + target are kept
  // so the retry re-runs the SAME file as a new generation attempt
  // (the generation semantics themselves are unchanged).
  const [importWarning, setImportWarning] = useState<string | null>(null);
  const [failedImport, setFailedImport] = useState<{ file: File; target: Book | null } | null>(null);
  const [listNotice, setListNotice] = useState<MutationNotice | null>(null);
  // Presentation only (LIFE-DESIGN-001-B2A): the import area and the
  // reading-log area start collapsed on every open — fold state is
  // never persisted.
  const [showImport, setShowImport] = useState(false);
  const [showLog, setShowLog] = useState(false);

  // Add-book form
  const [showAdd, setShowAdd] = useState(false);
  const [aTitle, setATitle] = useState("");
  const [aAuthor, setAAuthor] = useState("");
  const [aSource, setASource] = useState<"owner" | "claude">("owner");
  const [aStatus, setAStatus] = useState<Book["status"]>("want");
  const [aImport, setAImport] = useState<"none" | "pending">("none");
  const [aNote, setANote] = useState("");
  const addOp = useOpNotice<ApiRequest<typeof api, "addBook">>();

  // Reading log form
  const [lBookId, setLBookId] = useState<string>("");
  const [lDate, setLDate] = useState(library.today);
  const [lMinutes, setLMinutes] = useState("");
  const [lProgress, setLProgress] = useState("");
  const [lUnit, setLUnit] = useState<"page" | "chapter">("page");
  const [lNote, setLNote] = useState("");
  const logOp = useOpNotice<ApiRequest<typeof api, "logReading">>();
  const sessionDeleteOp = useOpNotice<number>();

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["library"] });
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  };

  const addBook = useMutation({
    mutationFn: (args: ApiRequest<typeof api, "addBook">) => api.addBook(args),
    onSuccess: (res) => {
      if (res.ok) {
        addKeyRef.current = newRequestId();
        setATitle("");
        setAAuthor("");
        setANote("");
        setShowAdd(false);
        addOp.saved(res.status === "replayed" ? "原键已保存，就是先前加入的那本书，没有重复添加" : "已加入书单");
        invalidate();
      } else {
        // Terminal key rejections rotate to a fresh key so the kept
        // input can be stored as a new row via the form's own button.
        if (res.status === "conflict" || res.status === "deleted") addKeyRef.current = newRequestId();
        addOp.failed(rejectionText(res.status, "保存失败，输入还在。"));
      }
    },
    onError: (_e, args) => addOp.failed("保存失败，输入还在。", args),
  });

  const logReading = useMutation({
    mutationFn: (args: ApiRequest<typeof api, "logReading">) => api.logReading(args),
    onSuccess: (res) => {
      if (res.ok) {
        logKeyRef.current = newRequestId();
        setLMinutes("");
        setLProgress("");
        setLNote("");
        logOp.saved(res.status === "replayed" ? "原键已保存，就是先前记下的那次阅读，没有重复计数" : "已记下这次阅读");
        invalidate();
      } else {
        if (res.status === "conflict" || res.status === "deleted") logKeyRef.current = newRequestId();
        logOp.failed(rejectionText(res.status, "保存失败，输入还在。"));
      }
    },
    onError: (_e, args) => logOp.failed("保存失败，输入还在。", args),
  });

  const deleteSession = useMutation({
    mutationFn: (id: number) => api.deleteReadingSession({ id }),
    onSuccess: (res) => {
      if (res.ok) {
        sessionDeleteOp.saved("这条阅读记录已删除");
        invalidate();
      } else {
        sessionDeleteOp.failed(rejectionText(res.status, "删除失败，这条记录还在。"));
      }
    },
    onError: (_e, id) => sessionDeleteOp.failed("删除失败，这条记录还在。", id),
  });

  // --- EPUB import -------------------------------------------------
  const pickFileFor = (book: Book | null) => {
    importTargetRef.current = book;
    fileRef.current?.click();
  };

  const runImport = async (file: File, retryTarget?: Book | null) => {
    const target = retryTarget !== undefined ? retryTarget : importTargetRef.current;
    setImportError(null);
    setImportNote(null);
    setImportWarning(null);
    setFailedImport(null);
    // One import attempt = one generation key (CMP-READ-IMPORT-001).
    // Every write of this attempt — begin, file upload, chapter
    // chunks, finish — carries this key, so retrying any step under
    // the same key replays safely against the ledger, and a later
    // attempt (a new key) can never be disturbed by this attempt's
    // late arrivals. A re-import therefore always mints a fresh key,
    // for existing books too.
    const importRequestId = newRequestId();
    let begunBookId: number | null = null;
    // A complete saved copy exists: a successful import switches
    // the book to the new version wholesale, and a failed one must
    // be recorded as failed (the server keeps the saved copy fully
    // readable — body, file, label, position — either way).
    const targetHadLiveCopy = target != null && target.chapterCount > 0;
    try {
      setImportPhase("正在本机解析 EPUB…");
      const parsed = await parseEpub(file);
      const versionLabel = file.name;
      const begun = await api.beginImport({
        requestId: importRequestId,
        title: target?.title ?? parsed.title,
        author: target?.author ?? parsed.author ?? undefined,
        source: target?.source ?? "owner",
        versionLabel,
        existingBookId: target?.id ?? null,
      });
      if (!begun.ok || begun.id == null) {
        throw new FixedFailureError(begun.forbidden ? "当前身份无权导入（仅所有者可用）" : "无法开始导入（这本书可能已被删除，或导入状态有冲突）");
      }
      const bookId = begun.id;
      begunBookId = bookId;
      try {
        setImportPhase("正在保存原文件…");
        const { dataBase64 } = await fileToBase64(file);
        const uploaded = await api.uploadImportFile({
          bookId,
          importId: importRequestId,
          dataBase64,
        });
        if (!uploaded.ok) throw new FixedFailureError("导入失败，请重试。");
      } catch {
        // The original file could not be stored; chapters still save.
        // The failure is surfaced, not hidden.
        setImportWarning("原文件保存失败，但正文仍会继续导入；导入完成后这条提醒仍会留着。");
      }
      const chunkSize = 4;
      for (let i = 0; i < parsed.chapters.length; i += chunkSize) {
        setImportPhase(
          `正在保存章节 ${Math.min(i + chunkSize, parsed.chapters.length)} / ${parsed.chapters.length}…`,
        );
        const chunk = parsed.chapters.slice(i, i + chunkSize).map((c, j) => ({
          idx: i + j,
          title: c.title,
          html: c.html,
        }));
        const saved = await api.saveImportChapters({
          bookId,
          importId: importRequestId,
          chapters: chunk,
        });
        if (!saved.ok) throw new FixedFailureError("章节保存失败");
      }
      const finished = await api.finishImport({
        bookId,
        importId: importRequestId,
        ok: true,
        chapterCount: parsed.chapters.length,
      });
      if (!finished.ok) throw new FixedFailureError("导入收尾失败");
      setImportPhase(null);
      if (!targetHadLiveCopy) {
        setImportNote(`《${target?.title ?? parsed.title}》导入完成，共 ${parsed.chapters.length} 章，已可阅读。`);
      }
      if (targetHadLiveCopy) {
        // Promotion switched body, contents, file and version label
        // to the new version in one step. The saved reading
        // position belonged to the old version's chapters and does
        // not carry over — say so plainly instead of implying it
        // migrated.
        setImportNote(
          `《${target?.title ?? parsed.title}》已切换到新版本「${file.name}」，将从头开始阅读。`,
        );
      }
      invalidate();
    } catch (e) {
      // L0.5: raw error text (server/upstream/file) is never shown or stored.
      const message = fixedFailureText(e, "导入失败，请重试。");
      // Record the failure against the generation this attempt began
      // (bound by its key, so it can never disturb a newer import).
      // This runs even when the book already has a readable copy:
      // the server's failure finish moves only the import status —
      // the saved copy's chapters, file, version label and reading
      // position stay exactly as they were, and the book card keeps
      // offering 继续阅读已保存版本 alongside 重试新版本.
      if (begunBookId != null) {
        try {
          const { dataBase64 } = await fileToBase64(file);
          await api.uploadImportFile({
            bookId: begunBookId,
            importId: importRequestId,
            dataBase64,
          });
        } catch {
          /* original file stays wherever it already was */
        }
        try {
          await api.finishImport({
            bookId: begunBookId,
            importId: importRequestId,
            ok: false,
            error: message,
          });
        } catch {
          /* the failure record itself could not be written; the
             error below is still shown, never swallowed */
        }
        invalidate();
      }
      setImportPhase(null);
      setImportError(message);
      setFailedImport({ file, target });
    }
  };

  const groups: Array<{ status: Book["status"]; label: string }> = [
    { status: "reading", label: "● 在读" },
    { status: "want", label: "○ 想读" },
    { status: "done", label: "✓ 读完" },
  ];
  const sessions = [...library.sessions].reverse().slice(0, 20);
  const sessionTotal = library.sessions.length;
  const latestSessionDate =
    library.sessions.length > 0
      ? library.sessions.reduce((m, s) => (s.date > m ? s.date : m), "")
      : null;
  const bookTitle = (id: number | null) =>
    id != null ? (library.books.find((b) => b.id === id)?.title ?? null) : null;

  return (
    <div className="space-y-8">
      <input
        ref={fileRef}
        type="file"
        accept=".epub,application/epub+zip"
        aria-label="选择 EPUB 文件"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void runImport(f);
        }}
      />

      <section aria-label="导入新书">
        <button
          type="button"
          aria-expanded={showImport}
          onClick={() => setShowImport((v) => !v)}
          className="rounded-lg bg-[var(--accent)] px-4 py-2.5 text-sm font-medium text-[var(--on-accent)]"
        >
          {showImport ? "▲ 收起导入" : "＋ 导入新书"}
        </button>
        {importPhase && (
          <p role="status" className="mt-2 text-sm font-medium text-[var(--accent)]">
            ◐ {importPhase}
          </p>
        )}
        {importWarning && (
          <p role="alert" className="mt-2 text-sm text-[var(--accent2)]">
            ⚠ {importWarning}
          </p>
        )}
        {importError && (
          <div className="mt-2">
            <p role="alert" className="text-sm text-[var(--accent2)]">
              ⚠ 导入失败：{importError}。原文件与原阅读位置都保留着。导入的每一代都是一次独立尝试，所以重试不是原样重交旧代，而是用同一个文件开新的一代重新导入，旧代的暂存不会混进来。
            </p>
            {failedImport && (
              <button
                type="button"
                disabled={importPhase != null}
                onClick={() => void runImport(failedImport.file, failedImport.target)}
                className="mt-2 rounded-lg border border-[var(--accent2)] px-3 py-1.5 text-sm font-medium text-[var(--accent2)] disabled:opacity-50"
              >
                ↻ 重试导入（同一个文件，新的一代）
              </button>
            )}
          </div>
        )}
        {importNote && (
          <p role="status" className="mt-2 text-sm font-medium text-[var(--accent)]">
            ✓ {importNote}
          </p>
        )}
        <Provenance
          title="导入进度与结果"
          lines={[
            "【原始记录】EPUB 是你选的文件，在本机解析：按 OPF spine 顺序取正文，跳过空壳章节，章名取目录（nav/NCX）、否则取首个标题的前 120 字；脚本、样式、图片、远程引用等在净化时被去掉，所以正文不是原文件逐字复刻，图片内容未存入。",
            "【派生值】「正在保存章节 X / Y」：每批 4 章，X = 本批的末章序号（min(批首+4, Y)），在该批保存之前就显示，所以 X 是进行到的位置、不是已确认存下的章数；Y 是本机解析出的章数。收尾校验：暂存章节须大于 0、序号 0 到 N-1 连续无缺，且与解析章数完全相等，否则整代记为失败、旧 live 版本不动。",
            "原文件保存失败时正文仍继续导入并明说；失败文案是固定类别，不含文件内容。导入不产生阅读记录，也不推断你读过多少；只加书名的条目仅入书单。",
          ]}
          missing={[
            ...(importPhase == null && importError == null && importNote == null ? ["当前无进行中或刚结束的导入"] : []),
            ...(importError != null ? ["本次导入未完整成功（见上方失败类别）"] : []),
          ]}
        />
        {showImport && (
          <>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={importPhase != null}
            onClick={() => pickFileFor(null)}
            className="rounded-lg bg-[var(--accent)] px-4 py-2.5 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50"
          >
            导入 EPUB 新书
          </button>
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            aria-expanded={showAdd}
            className="rounded-lg border border-[var(--border)] px-4 py-2.5 text-sm"
          >
            {showAdd ? "收起" : "＋ 只加书名（微信读书书架等）"}
          </button>
        </div>
        {!showAdd && <MutationStatus notice={addOp.notice} />}
        <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
          EPUB 在这台设备上解析，正文只存入本应用的私有存储，不会上传到任何外部服务。
          只加书名的条目仅入书单，不代表已读或已导入全文。
        </p>
        {showAdd && (
          <div className="mt-3 space-y-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <div>
              <label htmlFor="add-title" className={labelCls}>书名</label>
              <input {...FIELDS.addBook.title} id="add-title" value={aTitle} onChange={(e) => setATitle(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label htmlFor="add-author" className={labelCls}>作者（可空）</label>
              <input {...FIELDS.addBook.author} id="add-author" value={aAuthor} onChange={(e) => setAAuthor(e.target.value)} className={inputCls} />
            </div>
            <div className="flex gap-2">
              <div className="flex-1">
                <label htmlFor="add-source" className={labelCls}>来源</label>
                <select id="add-source" value={aSource} onChange={(e) => setASource(e.target.value as "owner" | "claude")} className={inputCls}>
                  <option value="owner">自选</option>
                  <option value="claude">Muse 推荐</option>
                </select>
              </div>
              <div className="flex-1">
                <label htmlFor="add-status" className={labelCls}>状态</label>
                <select id="add-status" value={aStatus} onChange={(e) => setAStatus(e.target.value as Book["status"])} className={inputCls}>
                  <option value="want">○ 想读</option>
                  <option value="reading">● 在读</option>
                  <option value="done">✓ 读完</option>
                </select>
              </div>
              <div className="flex-1">
                <label htmlFor="add-import" className={labelCls}>全文</label>
                <select id="add-import" value={aImport} onChange={(e) => setAImport(e.target.value as "none" | "pending")} className={inputCls}>
                  <option value="none">仅书单</option>
                  <option value="pending">待导入 EPUB</option>
                </select>
              </div>
            </div>
            <div>
              <label htmlFor="add-note" className={labelCls}>备注（可空）</label>
              <textarea {...FIELDS.addBook.note} id="add-note" value={aNote} onChange={(e) => setANote(e.target.value)} rows={2} className={inputCls} />
            </div>
            <MutationStatus
              notice={addOp.notice}
              pending={addBook.isPending}
              pendingText="正在加入书单…"
              onRetry={retryHandler(addOp, (v) => addBook.mutate(v))}
            />
            <button
              type="button"
              disabled={addBook.isPending || !aTitle.trim()}
              onClick={() =>
                addBook.mutate({
                  requestId: addKeyRef.current,
                  title: aTitle.trim(),
                  author: aAuthor.trim() || undefined,
                  source: aSource,
                  status: aStatus,
                  note: aNote.trim() || undefined,
                  importStatus: aImport,
                })
              }
              className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50"
            >
              {addBook.isPending ? "◐ 保存中…" : "加入书单"}
            </button>
          </div>
        )}
          </>
        )}
      </section>

      <Provenance
        title="书单分组"
        lines={[
          "【派生值】未删除的书按编号升序取回，再按【自设值】状态分成 ● 在读、○ 想读、✓ 读完三组依次显示；空组整组不列书、另以「分组/筛选无符合项」点名，组内不按进度、最近阅读或书名排序。想读是【计划值】式的意向，分组不校验你是否真的在读或读完。",
          "书单为空只代表账内无未删除的书；账外读过什么未记录/无法确认。",
        ]}
        missing={[
          ...(library.books.length === 0 ? ["书单为空"] : []),
          ...groups.filter((g) => !library.books.some((b) => b.status === g.status)).map((g) => `「${g.label}」组无符合项`),
        ]}
      />

      <MutationStatus notice={listNotice} />
      {groups.map((g) => {
        const books = library.books.filter((b) => b.status === g.status);
        if (books.length === 0) return null;
        return (
          <section key={g.status} aria-label={g.label}>
            <h2 className="text-xs font-medium tracking-wide text-[var(--dim)]">{g.label}</h2>
            <div className="mt-2 space-y-3">
              {books.map((b) => (
                <BookCard
                  key={b.id}
                  book={b}
                  onOpenReader={onOpenReader}
                  onImportFile={(book) => pickFileFor(book)}
                  importing={importPhase != null}
                  onDeleted={(text) => setListNotice({ state: "saved", text })}
                />
              ))}
            </div>
          </section>
        );
      })}
      {library.books.length > 0 &&
        groups
          .filter((g) => !library.books.some((b) => b.status === g.status))
          .map((g) => (
            <ReadState
              key={g.status}
              kind="filtered"
              compact
              title={`「${g.label}」组没有书`}
              detail={`这是当前分组的结果，不是书单为空——书单共 ${library.books.length} 本，都在其他组。`}
            />
          ))}
      {library.books.length === 0 && (
        <ReadState
          kind="empty"
          title="读取成功，书单里确实没有书"
          detail="下一步：用上方「＋ 导入新书」导入 EPUB，或只加书名入书单。账外读过什么无法判断。"
        />
      )}

      <section aria-label="阅读记录" className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <button
          type="button"
          aria-expanded={showLog}
          onClick={() => setShowLog((v) => !v)}
          className="flex w-full items-center justify-between gap-2 text-left"
        >
          <span className="text-base font-semibold">阅读记录</span>
          <span className="text-xs text-[var(--dim)]">
            {sessionTotal > 0
              ? `最近一次 ${latestSessionDate} · 共 ${sessionTotal} 条 · ${showLog ? "▲ 收起" : "▼ 展开"}`
              : `共 0 条 · ${showLog ? "▲ 收起" : "▼ 展开"}`}
          </span>
        </button>
        <Provenance
          title="阅读记录汇总与列表"
          lines={[
            "【派生值】共 N 条 = 未删除阅读记录行数（全时段）；最近一次 = 全部记录日期字符串的最大值（未来日期也会成为「最近一次」）。展开的列表按编号倒序只取 20 条——是登记顺序最近 20 条，不是日期最近 20 条，超出部分不在本页显示但仍计入汇总。",
            "【原始记录】日期、时长、进度与备注是你记下的：日期表单初值是服务端 America/Los_Angeles 今日、可改，存下后按 YYYY-MM-DD 原样用；时长为整数分钟 0–1440，空着是「时长未记」、不等于 0；进度是【自设值】数值加单位（单位未记录时按页显示），无总页数、不算百分比。时长显示小于 60 分钟用分钟，否则 floor(分钟/60) 小时加余数。",
            "书名按书编号现查书单：未选书、或那本书已删除时都显示「未指定书」，两者在本页无法区分。没记下的阅读未记录/无法确认。",
          ]}
          missing={[
            ...(sessionTotal === 0 ? ["暂无阅读记录"] : []),
            ...(sessionTotal > 20 ? [`列表只显示 20 条，另有 ${sessionTotal - 20} 条未在本页列出`] : []),
            ...(library.sessions.some((x) => x.minutes == null) ? [`${library.sessions.filter((x) => x.minutes == null).length} 条时长未记`] : []),
            ...(library.sessions.some((x) => x.bookId == null || !library.books.some((b) => b.id === x.bookId)) ? ["有记录未指定书或所指的书已删除"] : []),
          ]}
        />
        {showLog && (
          <>
        <h3 className="mt-4 text-sm font-semibold">记一次阅读</h3>
        <p className="mt-1 text-xs text-[var(--dim)]">
          只有这里记下的才算阅读日；导入、看回味都不算。
        </p>
        <div className="mt-3 space-y-3">
          <div className="flex gap-2">
            <div className="flex-1">
              <label htmlFor="log-book" className={labelCls}>书（可不选）</label>
              <select id="log-book" value={lBookId} onChange={(e) => setLBookId(e.target.value)} className={inputCls}>
                <option value="">不指定</option>
                {library.books.map((b) => (
                  <option key={b.id} value={b.id}>《{b.title}》</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="log-date" className={labelCls}>日期</label>
              <input id="log-date" type="date" value={lDate} onChange={(e) => setLDate(e.target.value)} className={inputCls} />
            </div>
          </div>
          <div className="flex gap-2">
            <div className="flex-1">
              <label htmlFor="log-minutes" className={labelCls}>时长（分钟，可空＝未记）</label>
              <input {...FIELDS.logReading.minutes} id="log-minutes" inputMode="numeric" value={lMinutes} onChange={(e) => setLMinutes(e.target.value)} placeholder="如 30" className={inputCls} />
            </div>
            <div className="flex-1">
              <label htmlFor="log-progress" className={labelCls}>读到（可空）</label>
              <input {...FIELDS.logReading.progressValue} id="log-progress" inputMode="numeric" value={lProgress} onChange={(e) => setLProgress(e.target.value)} placeholder="如 128" className={inputCls} />
            </div>
            <div>
              <label htmlFor="log-unit" className={labelCls}>单位</label>
              <select id="log-unit" value={lUnit} onChange={(e) => setLUnit(e.target.value as "page" | "chapter")} className={inputCls}>
                <option value="page">页</option>
                <option value="chapter">章</option>
              </select>
            </div>
          </div>
          <div>
            <label htmlFor="log-note" className={labelCls}>备注（可空）</label>
            <input {...FIELDS.logReading.note} id="log-note" value={lNote} onChange={(e) => setLNote(e.target.value)} className={inputCls} />
          </div>
          <MutationStatus
            notice={logOp.notice}
            pending={logReading.isPending}
            pendingText="正在记下这次阅读…"
            onRetry={retryHandler(logOp, (v) => logReading.mutate(v))}
          />
          <button
            type="button"
            disabled={logReading.isPending}
            onClick={() =>
              logReading.mutate({
                requestId: logKeyRef.current,
                bookId: lBookId ? Number(lBookId) : null,
                date: lDate || undefined,
                minutes: lMinutes.trim() === "" ? null : Number(lMinutes),
                progressValue: lProgress.trim() === "" ? null : Number(lProgress),
                progressUnit: lProgress.trim() === "" ? null : lUnit,
                note: lNote.trim() || undefined,
              })
            }
            className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50"
          >
            {logReading.isPending ? "◐ 保存中…" : "记下这次阅读"}
          </button>
        </div>
        <MutationStatus
          notice={sessionDeleteOp.notice}
          pending={deleteSession.isPending}
          pendingText="正在删除这条阅读记录…"
          onRetry={retryHandler(sessionDeleteOp, (v) => deleteSession.mutate(v))}
        />
        {sessionTotal === 0 && (
          <ReadState kind="empty" title="读取成功，确实没有阅读记录" detail="用上方表单记一次阅读后，阅读日与时长才开始计数；导入和看回味都不算。" />
        )}
        {sessionTotal > 20 && (
          <ReadState kind="partial" compact title={`列表只列登记顺序最近 20 条，另有 ${sessionTotal - 20} 条未在本页列出`} detail="汇总仍算全部记录；未列出的条目内容在本页无法查看。" />
        )}
        {sessions.length > 0 && (
          <ul className="mt-4 divide-y divide-[var(--border)] border-t border-[var(--border)]">
            {sessions.map((s) => (
              <li key={s.id} className="flex items-center gap-2 py-2 text-sm">
                <span className="tabular-nums text-[var(--dim)]">{s.date}</span>
                <span className="min-w-0 flex-1 truncate">
                  {bookTitle(s.bookId) ? `《${bookTitle(s.bookId)}》` : "未指定书"}
                  {s.progressValue != null
                    ? ` · 读到第 ${s.progressValue} ${s.progressUnit === "chapter" ? "章" : "页"}`
                    : ""}
                  {s.note ? ` · ${s.note}` : ""}
                </span>
                <span className="shrink-0 text-[var(--dim)]">
                  {s.minutes != null ? fmtMinutes(s.minutes) : "时长未记"}
                </span>
                <button
                  type="button"
                  aria-label={`删除 ${s.date} 的阅读记录`}
                  disabled={deleteSession.isPending}
                  onClick={() => deleteSession.mutate(s.id)}
                  className="shrink-0 rounded px-2 py-1 text-xs text-[var(--dim)]"
                >
                  删除
                </button>
              </li>
            ))}
          </ul>
        )}
          </>
        )}
      </section>
    </div>
  );
}

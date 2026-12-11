import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
CartesianGrid,
Line,
LineChart,
ResponsiveContainer,
Tooltip,
XAxis,
YAxis,
} from "recharts";
import { api, type ApiRequest } from "./api";
import { MutationStatus, rejectionText, retryHandler, useOpNotice } from "./MutationStatus";
import { Provenance } from "./Provenance";
import { ReadState } from "./ReadStates";
import {
FIELDS,
fmtMinutes,
snippetVersionState,
sourceLabelOf,
type Book,
type Dashboard,
type Library,
} from "./lib";

export function Home({
  dashboard,
  library,
  onOpenReader,
  onGoSnippets,
  onGoBooks,
  onGoCards,
}: {
  dashboard: Dashboard;
  // L2.4: null when the library read is missing — the dashboard
  // still renders, only the book linkage is unjudgeable.
  library: Library | null;
  onOpenReader: (book: Book, chapter?: number, offset?: number) => void;
  onGoSnippets: () => void;
  onGoBooks: () => void;
  onGoCards: () => void;
}) {
  const queryClient = useQueryClient();
  const [reflectionDraft, setReflectionDraft] = useState<string | null>(null);
  const reflectionOp = useOpNotice<ApiRequest<typeof api, "updateSnippetReflection">>();
  const internalizedOp = useOpNotice<boolean>();
  const savor = dashboard.savor;
  const totals = dashboard.totals;

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    void queryClient.invalidateQueries({ queryKey: ["library"] });
  };

  const saveReflection = useMutation({
    mutationFn: (args: ApiRequest<typeof api, "updateSnippetReflection">) =>
      api.updateSnippetReflection(args),
    onSuccess: (res) => {
      if (res.ok) {
        setReflectionDraft(null);
        reflectionOp.saved("感悟已记下");
        invalidate();
      } else {
        if (res.status === "conflict") invalidate();
        reflectionOp.failed(rejectionText(res.status, "保存失败，输入还在。"));
      }
    },
    onError: (_e, args) => reflectionOp.failed("保存失败，输入还在。", args),
  });

  const toggleInternalized = useMutation({
    mutationFn: (internalized: boolean) =>
      api.setSnippetInternalized({ id: savor?.id ?? -1, internalized }),
    onSuccess: (res, internalized) => {
      if (res.ok) {
        internalizedOp.saved(internalized ? "已标为已内化" : "已取消内化");
        invalidate();
      } else {
        internalizedOp.failed(rejectionText(res.status, "更新失败，标记没有改变。"));
      }
    },
    onError: (_e, internalized) =>
      internalizedOp.failed("更新失败，标记没有改变。", internalized),
  });

  const savorBook =
    savor?.bookId != null && library
      ? (library.books.find((b) => b.id === savor.bookId) ?? null)
      : null;
  const draftCount = library
    ? library.snippets.filter((x) => x.status === "draft").length
    : null;

  const series = dashboard.series;
  const lastPoint = series[series.length - 1];

  return (
    <div className="space-y-8">
      {/* 片刻回味 */}
      <section aria-label="片刻回味">
        <h2 className="text-xs font-medium tracking-wide text-[var(--dim)]">片刻回味</h2>
        {savor ? (
          <article className="mt-3 border-y-2 border-[var(--text)] py-5">
            <blockquote className="font-serif-book text-[22px] leading-relaxed">
              「{savor.text}」
            </blockquote>
            <p className="mt-3 text-sm text-[var(--dim)]">{sourceLabelOf(savor)}</p>
            {savor.tags.length > 0 && (
              <p className="mt-2 flex flex-wrap gap-1.5">
                {savor.tags.map((t) => (
                  <span
                    key={`${t.tag}-${t.origin}`}
                    className={`rounded-full px-2 py-0.5 text-xs ${
                      t.origin === "suggested"
                        ? "border border-dashed border-[var(--dim)] text-[var(--dim)]"
                        : "bg-[var(--accent)]/10 text-[var(--accent)]"
                    }`}
                  >
                    {t.tag}
                    {t.origin === "suggested" ? "（建议）" : ""}
                  </span>
                ))}
              </p>
            )}
            {savor.thinkPrompt && (
              <p className="mt-4 text-[15px] leading-relaxed">
                <span className="mr-2 rounded bg-[var(--accent)]/10 px-1.5 py-0.5 text-xs font-medium text-[var(--accent)]">
                  思考提示
                </span>
                {savor.thinkPrompt}
              </p>
            )}
            {savor.reflection && reflectionDraft == null && (
              <p className="mt-3 border-l-2 border-[var(--ok)] pl-3 text-[15px] leading-relaxed">
                <span className="mr-2 text-xs font-medium text-[var(--ok)]">我的感悟</span>
                {savor.reflection}
              </p>
            )}
            {reflectionDraft != null && (
              <div className="mt-3">
                <label htmlFor="savor-reflection" className="text-sm font-medium">
                  补记新感悟
                </label>
                <textarea
                  {...FIELDS.updateSnippetReflection.reflection} id="savor-reflection"
                  value={reflectionDraft}
                  onChange={(e) => setReflectionDraft(e.target.value)}
                  rows={3}
                  className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[15px]"
                />
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    disabled={saveReflection.isPending}
                    onClick={() =>
                      saveReflection.mutate({
                        id: savor.id,
                        version: savor.version,
                        reflection: reflectionDraft ?? "",
                      })
                    }
                    className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)]"
                  >
                    {saveReflection.isPending ? "◐ 保存中…" : "保存感悟"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setReflectionDraft(null)}
                    className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm"
                  >
                    取消
                  </button>
                </div>
              </div>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              {reflectionDraft == null && (
                <button
                  type="button"
                  onClick={() => setReflectionDraft(savor.reflection ?? "")}
                  className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm"
                >
                  {savor.reflection ? "修改感悟" : "✎ 补记感悟"}
                </button>
              )}
              <button
                type="button"
                disabled={toggleInternalized.isPending}
                onClick={() => toggleInternalized.mutate(!savor.internalized)}
                aria-pressed={savor.internalized}
                className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm"
              >
                {toggleInternalized.isPending ? "◐ 保存中…" : savor.internalized ? "↩ 取消内化" : "✓ 标为已内化"}
              </button>
              {savorBook != null && savorBook.chapterCount > 0 && (() => {
                // Same shared tri-state as the snippets list
                // (lib.ts snippetVersionState): a located return is
                // offered ONLY when the snippet provably belongs to
                // the book's current live version.
                const versionState = snippetVersionState(savor, savorBook);
                if (versionState === "same") {
                  return (
                    <button
                      type="button"
                      onClick={() =>
                        onOpenReader(
                          savorBook,
                          savor.chapterIdx ?? undefined,
                          savor.charOffset ?? undefined,
                        )
                      }
                      className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm"
                    >
                      回到原文
                    </button>
                  );
                }
                return (
                  <span className="inline-flex flex-wrap items-center gap-2">
                    <span className="text-xs text-[var(--dim)]">
                      {versionState === "replaced"
                        ? "原文版本已替换：已保存的原句如上，旧位置无法在新版中确认。"
                        : "无法确认这段原文与当前版本是否一致（版本记录缺失）。"}
                    </span>
                    <button
                      type="button"
                      onClick={() => onOpenReader(savorBook)}
                      className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm"
                    >
                      打开当前版本
                    </button>
                  </span>
                );
              })()}
              <button
                type="button"
                onClick={onGoSnippets}
                className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm"
              >
                查看全部片段
              </button>
            </div>
            {library == null ? (
              <ReadState kind="partial" compact title="书房不在手上" detail="这条片段关联到哪本书、有无已保存正文、能否回到原文都无法判断；原文与出处快照照常显示。" />
            ) : savorBook == null ? (
              <ReadState kind="partial" compact title="未关联到书单中的书" detail="没有回原文入口；原文与出处快照照常显示，不猜它出自书单里哪本。" />
            ) : savorBook.chapterCount === 0 ? (
              <ReadState kind="partial" compact title="关联的书无已保存正文" detail="书目在、正文缺，所以无法回到原文定位；这不是片段不存在。" />
            ) : null}
            <MutationStatus
              notice={reflectionOp.notice}
              pending={saveReflection.isPending}
              pendingText="正在保存感悟…"
              onRetry={retryHandler(reflectionOp, (v) => saveReflection.mutate(v))}
            />
            <MutationStatus
              notice={internalizedOp.notice}
              pending={toggleInternalized.isPending}
              pendingText="正在保存内化标记…"
              onRetry={retryHandler(internalizedOp, (v) => toggleInternalized.mutate(v))}
            />
          </article>
        ) : (
          <div className="mt-3 border-y-2 border-[var(--text)] py-4">
            <ReadState
              kind="empty"
              title="读取成功，确实没有已保存片段"
              detail={
                draftCount != null && draftCount > 0
                  ? `另有 ${draftCount} 条待确认草稿不在回味范围里——去片段页确认后才会入选。读到有感觉的句子，在阅读器里选中也能存成片段。`
                  : "读到有感觉的句子，在阅读器里选中就能存成片段；也可以粘贴微信读书的片段进来。"
              }
              actions={[{ label: "去书单导入一本书", onClick: onGoBooks }]}
            />
          </div>
        )}
        <Provenance
          title="片刻回味"
          lines={[
            "【派生值】今日选哪条：服务端取全部未删除且状态为已保存的片段（按编号升序，无时间窗口），以 America/Los_Angeles 今日日期算 dayNumber = floor(该日 UTC 零点毫秒 / 86400000)，取第 dayNumber % 片段总数 条；草稿不入选，查看本身不写任何记录。片段增删会改变同一天的落点，代码未记录「哪天看过哪条」，历史回味无法确认。",
            "【原始记录】引文与出处是片段行存下的文字与书名/版本/章节快照；章节未记录时显示「章节不详」，不补猜。若来源是截图 OCR，初稿文字是【推断值】，经你确认后才成为这条记录，识别置信度未记录。",
            "【推断值】思考提示与带「（建议）」的标签是 AI 推断产出，不是原文事实；生成模型与生成时刻未记录/无法确认。【原始记录】我的感悟是你写下的文字；【自设值】你采用的标签与「已内化」标记由你设定，已内化只是显示状态，不计阅读、不计复用、不移动任何曲线，其标记日期不在本页 payload 中。",
            "【派生值】回到原文的判定：仅当片段与书都记录了 live 版本标记且相等才给定位入口；标记不同显示「原文版本已替换」，任一侧缺失显示无法确认，从不回填猜测。",
          ]}
          missing={
            savor
              ? [
                  ...(savor.chapterLabel == null ? ["本条章节未记录"] : []),
                  ...(savor.versionLabel == null ? ["本条版本标签未记录"] : []),
                  ...(savor.liveGen == null ? ["本条 live 版本标记未记录"] : []),
                  ...(savor.thinkPrompt == null ? ["本条无思考提示"] : []),
                  ...(savor.reflection == null ? ["本条无感悟"] : []),
                  ...(library == null ? ["书房缺失，关联无法判断"] : savorBook == null ? ["本条未关联到书单中的书"] : savorBook.chapterCount === 0 ? ["关联的书无已保存正文"] : []),
                ]
              : ["暂无已保存片段，今日无回味可选"]
          }
        />
      </section>

      {/* 复利总览：三列分开，不合并成一个分数 */}
      <section aria-label="复利总览">
        <h2 className="text-xs font-medium tracking-wide text-[var(--dim)]">复利总览</h2>
        <dl className="mt-3 grid grid-cols-3 gap-3">
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
            <dt className="text-xs text-[var(--dim)]">知识卡</dt>
            <dd className="mt-1 text-3xl font-semibold tabular-nums">{totals.cardTotal}</dd>
            <dd className="text-xs text-[var(--dim)]">张有效卡</dd>
          </div>
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
            <dt className="text-xs text-[var(--dim)]">↻ 被复用过的卡</dt>
            <dd className="mt-1 text-3xl font-semibold tabular-nums text-[var(--accent2)]">
              {totals.reusedCardCount}
            </dd>
            <dd className="text-xs text-[var(--dim)]">张至少用过一次</dd>
          </div>
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
            <dt className="text-xs text-[var(--dim)]">↻ 复用总次</dt>
            <dd className="mt-1 text-3xl font-semibold tabular-nums text-[var(--accent2)]">
              {totals.reuseTotal}
            </dd>
            <dd className="text-xs text-[var(--dim)]">次真实调用</dd>
          </div>
        </dl>
        <p className="mt-3 text-sm text-[var(--dim)]">
          连续阅读 {totals.streakDays} 天 · 共 {totals.readingDays} 个阅读日 · 已知时长{" "}
          {fmtMinutes(totals.knownMinutes)}
          {totals.unknownMinutesCount > 0
            ? ` · 另有 ${totals.unknownMinutesCount} 次时长未记`
            : ""}
        </p>

        {totals.unknownMinutesCount > 0 && (
          <ReadState kind="partial" compact title={`${totals.unknownMinutesCount} 次阅读时长未记`} detail="上方只是已知时长之和；真实总时长无法判断，未记不按 0 分钟折算。" />
        )}
        {totals.readingDays === 0 && (
          <ReadState kind="empty" compact title="读取成功，确实没有阅读记录" detail="连续天数与时长的 0 是账内无记录的真实计数；账外读过什么无法判断。去书单页记一次阅读后这里才有数字。" />
        )}
        <Provenance
          title="复利总览数字"
          lines={[
            "【派生值】三列（全时段，无窗口）：知识卡 = 未删除知识卡行数；被复用过的卡 = 卡仍未删除的复用记录中不同卡编号的个数；复用总次 = 这类复用记录的行数。卡被删除后，它的复用记录也一并退出三列；三列不合并成分数，无权重、无阈值、无取整。",
            "【派生值】阅读行只来自明确记下的阅读记录（未删除，导入、回味、已内化都不算）：阅读日 = 记录日期字符串的去重个数，日期按存下的 YYYY-MM-DD 原样用、不做时区换算（表单初值是服务端 America/Los_Angeles 今日，可改）；连续阅读以该时区今日为准——今日有记录就从今日往回数连续日，否则昨日有记录就从昨日数，都没有为 0。未来日期的记录会计入阅读日与时长，但不延长连续天数。",
            "【原始记录】每次时长是你记下的整数分钟（0–1440）；【派生值】已知时长 = 非空时长之和（记 0 算已知），空时长不按 0 折算、只单独数「另有 N 次时长未记」。显示换算：小于 60 分钟显示分钟，否则 floor(分钟/60) 小时加余数分钟，不四舍五入。",
            "本 app 没有阅读目标或计划量，此处无【计划值】；没记下的阅读未记录/无法确认，数字只代表账内记录。",
          ]}
          missing={[
            ...(totals.cardTotal === 0 ? ["暂无知识卡"] : []),
            ...(totals.reuseTotal === 0 ? ["暂无复用记录（下方「最近复用」显示真空态）"] : []),
            ...(totals.readingDays === 0 ? ["暂无阅读记录"] : []),
            ...(totals.unknownMinutesCount > 0 ? [`${totals.unknownMinutesCount} 次阅读时长未记`] : []),
          ]}
        />

        {series.length > 0 && lastPoint ? (
          <figure className="mt-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
            <figcaption className="text-sm font-medium">
              累计知识卡
              <span className="ml-2 text-xs font-normal text-[var(--dim)]">
                按保存日累计，截至 {lastPoint.date} 共 {lastPoint.cards} 张
              </span>
            </figcaption>
            <div className="mt-2 h-44" aria-hidden="true">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={series} margin={{ top: 8, right: 12, bottom: 0, left: -18 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis
                    dataKey="date"
                    tick={{ fontSize: 11, fill: "var(--dim)" }}
                    tickFormatter={(d: string) => d.slice(5)}
                    minTickGap={40}
                  />
                  <YAxis
                    domain={[0, "auto"]}
                    allowDecimals={false}
                    tick={{ fontSize: 11, fill: "var(--dim)" }}
                  />
                  <Tooltip
                    formatter={(value) => [`${value} 张`, "累计知识卡"]}
                    labelFormatter={(d) => String(d)}
                  />
                  <Line
                    type="monotone"
                    dataKey="cards"
                    stroke="var(--accent)"
                    strokeWidth={2.5}
                    dot={false}
                    activeDot={{ r: 4 }}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </figure>
        ) : totals.cardTotal > 0 ? (
          <ReadState
            kind="partial"
            title={`有 ${totals.cardTotal} 张知识卡，但画不出曲线`}
            detail="卡的保存日不在可画范围里（例如最早保存日在今日之后），所以没有曲线点——这不是还没有知识卡，上方计数照常有效，逐日累计无法判断。"
          />
        ) : (
          <ReadState
            kind="empty"
            title="读取成功，确实没有知识卡"
            detail="曲线会在第一张卡保存后出现——只按真实保存日累计，不补历史。下一步：从一条片段写成知识卡。"
          />
        )}
        {lastPoint && lastPoint.cards !== totals.cardTotal && (
          <ReadState kind="partial" compact title={`曲线末值 ${lastPoint.cards} 与知识卡总数 ${totals.cardTotal} 不一致`} detail="保存日在今日之后或跨度超过 3700 天的卡不进曲线；总数以计数为准，曲线不代表全部卡。" />
        )}
        <Provenance
          title="累计知识卡曲线"
          lines={[
            "【派生值】每张未删除知识卡按其真实保存时刻（created_at）换算到 America/Los_Angeles 日历日计数，从最早一张卡的保存日到该时区今日逐日累计（无卡的日子持平），不补历史；循环上限 3700 天，跨度超过时曲线停在第 3700 个点，标题的「截至」即最后一点日期。",
            "已删除的卡整张退出曲线（过去的累计也会随之变低，不是历史快照）；保存日在今日之后的卡不进入曲线，曲线末值可能小于上方知识卡总数。纵轴从 0 起、只显示整数刻度；线条是单调平滑连线，日与日之间的形状只是画法、不是数据。横轴标签只显示月-日。",
            "卡的保存时刻是【原始记录】，累计与分日是【派生值】；此处无推断、无计划线。",
          ]}
          missing={[
            ...(series.length === 0 ? ["暂无可画的曲线点（无卡，或最早保存日在今日之后）"] : []),
            ...(lastPoint && lastPoint.cards !== totals.cardTotal ? [`曲线末值 ${lastPoint.cards} 与知识卡总数 ${totals.cardTotal} 不一致（见上方口径）`] : []),
          ]}
        />
      </section>

      {/* 最近复用：只是预告（teaser），完整账本在知识卡页签 */}
      {(
        <section aria-label="最近复用">
          <h2 className="text-xs font-medium tracking-wide text-[var(--dim)]">最近复用 ↻</h2>
          {dashboard.recentReuses.length === 0 && (
            <ReadState
              kind={totals.reuseTotal > 0 ? "partial" : "empty"}
              title={totals.reuseTotal > 0 ? `计数有 ${totals.reuseTotal} 笔复用，但最近复用清单为空` : "读取成功，确实没有复用记录"}
              detail={totals.reuseTotal > 0 ? "两处对不上，最近几笔无法判断；不拿空清单冒充没有复用。" : "在决策、项目或讨论里真正用上一张卡后，去知识卡页登记复用，这里才有记录。"}
            />
          )}
          <ul className="mt-2 divide-y divide-[var(--border)]">
            {dashboard.recentReuses.map((r) => (
              <li key={r.id} className="py-2.5">
                <p className="text-sm">
                  <span className="font-medium">「{r.cardCore}」</span>
                  <span className="ml-2 text-xs text-[var(--dim)]">{r.date}</span>
                </p>
                <p className="mt-0.5 text-sm text-[var(--dim)]">
                  {r.scene} → {r.outcome}
                </p>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-[var(--dim)]">
            这里只列最近几笔，是完整账本的预告。
          </p>
          <button
            type="button"
            onClick={onGoCards}
            className="mt-2 rounded-lg border border-[var(--border)] px-3 py-2 text-sm"
          >
            去「知识卡」看完整复用账本
          </button>
          <Provenance
            title="最近复用"
            lines={[
              "【原始记录】日期、场景与结果是登记复用时写下的文字，日期按存下的 YYYY-MM-DD 原样显示；卡的一句话核心取卡当前的核心（卡改过名这里会跟着变，不是复用当时的快照）。",
              "【派生值】取舍：卡仍未删除的全部复用记录按编号升序，取最后 5 笔再倒序——「最近」指登记顺序最近，不是日期最近；完整账本在知识卡页。复用只登记真实调用，代码不校验场景是否属实，未登记者未记录/无法确认。",
            ]}
            missing={[]}
          />
        </section>
      )}
    </div>
  );
}

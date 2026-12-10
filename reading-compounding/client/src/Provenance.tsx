// L2.1 呈现层：每个结论表面紧邻一份可展开的「来源、公式与缺失项」。
// 这里只有说明文字的容器——不计算任何业务数字、不读写数据、不触发
// 推断。文字标签
// 按各表面实际适用处写在说明里，状态从不只靠颜色区分。说明中的
// 公式常量/阈值由 validate-l2-provenance.mjs 与生产代码静态交叉锁定。

export function Provenance({
title,
lines,
missing,
}: {
title: string;
lines: string[];
// 按现有 payload 此刻能判断的缺失项；判断不了的口径在 lines 里
// 如实写「未记录/无法确认」，不在这里猜。
missing: string[];
}) {
return (
<details className="mt-3 rounded-lg border border-[var(--border)] px-3 py-2">
<summary className="cursor-pointer text-xs font-medium text-[var(--dim)]">
来源、公式与缺失项：{title}
</summary>
<ul className="mt-2 list-disc space-y-1 pl-5 text-xs leading-relaxed text-[var(--dim)]">
{lines.map((line) => (
<li key={line}>{line}</li>
))}
<li>
当前缺失项：
{missing.length > 0
? missing.join("；")
: "无（仅指按现有 payload 能判断的项目）"}
。
</li>
</ul>
</details>
);
}

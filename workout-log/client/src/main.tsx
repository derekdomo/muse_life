import { setFailureNoticeText, SpaceActionError, spaceQueryClient } from "@hatch/space-sdk/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./theme.css";

// L0.5: the SDK's automatic mutation-failure notice never displays
// an upstream exception, response body, path, health value, or
// training detail. Only stable failure categories are mapped to
// fixed local copy; inline handlers already use fixed copy too.
setFailureNoticeText((error) => {
  if (error instanceof SpaceActionError) {
    if (error.code === "action_outcome_unknown") return "未能确认操作结果，请重新加载后检查。";
    if (error.code === "view_only" || error.code === "peer_artifact_view_only") return "当前为只读状态，无法保存。";
    if (error.code === "storage_quota_exceeded") return "存储空间不足，无法保存。";
  }
  return "操作失败，请稍后再试。";
});

const rootEl = document.querySelector<HTMLElement>("[data-generated-space-root]");
if (!rootEl) {
  throw new Error("missing generated space root element");
}

// If you edit this file: keep `<QueryClientProvider client={spaceQueryClient}>`
// wrapping the app (every space shares the SDK's QueryClient), and keep
// BOTH the `hatch-space-root` class AND the `data-hatch-space-root`
// attribute on the outer div. The SDK styles select on
// `.hatch-space-root[data-hatch-space-root]` to apply mobile safe-area
// insets (notches, gesture bars, etc.), correct viewport sizing, and the
// hosting header/chrome offsets — dropping either breaks layout silently.
createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={spaceQueryClient}>
      <div className="hatch-space-root" data-hatch-space-root>
        <App />
      </div>
    </QueryClientProvider>
  </StrictMode>,
);

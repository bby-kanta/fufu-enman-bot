import type { ShareTopicRow } from "./db.js";
import { effectiveStatus } from "./db.js";
import { escapeHtml } from "./escape.js";

const pageStyle = `
  :root { color-scheme: light; font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Noto Sans JP", sans-serif; }
  body { margin: 0; background: #f7f3ec; color: #242424; }
  main { max-width: 760px; margin: 0 auto; padding: 32px 18px 48px; }
  .card { background: #fffdf9; border: 1px solid #e5dccd; border-radius: 18px; padding: 24px; box-shadow: 0 8px 30px rgba(80, 60, 30, 0.08); }
  h1 { font-size: 1.55rem; margin: 0 0 10px; }
  h2 { font-size: 1.05rem; margin: 24px 0 8px; color: #4d5566; }
  p { line-height: 1.75; }
  .notice { background: #fff7d6; border: 1px solid #ead78a; border-radius: 12px; padding: 12px 14px; }
  .field { white-space: pre-wrap; background: #f8f8f8; border-radius: 10px; padding: 12px; line-height: 1.65; }
  .meta { color: #667085; font-size: 0.92rem; }
  form { margin-top: 24px; display: grid; gap: 16px; }
  label.check { display: flex; gap: 10px; align-items: flex-start; font-weight: 650; line-height: 1.55; }
  input[type="checkbox"] { width: 20px; height: 20px; margin-top: 2px; }
  .actions { display: flex; flex-wrap: wrap; gap: 12px; }
  button { border: 0; border-radius: 999px; padding: 13px 20px; font-weight: 700; font-size: 1rem; cursor: pointer; }
  .approve { background: #3957d6; color: white; }
  .cancel { background: #ecebe7; color: #333; }
  .error { background: #ffe7e7; border: 1px solid #ffb6b6; border-radius: 10px; padding: 10px 12px; color: #9b1c1c; }
  .ok { background: #e7f7ed; border: 1px solid #9ed8b4; border-radius: 10px; padding: 10px 12px; color: #17673a; }
`;

function shell(title: string, body: string): string {
  return `<!doctype html>
<html lang="ja">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow">
  <title>${escapeHtml(title)}</title>
  <style>${pageStyle}</style>
</head>
<body><main>${body}</main></body>
</html>`;
}

function field(label: string, value: string): string {
  return `<h2>${escapeHtml(label)}</h2><div class="field">${escapeHtml(value)}</div>`;
}

export function renderApprovalPage(row: ShareTopicRow, now: number, error?: string): string {
  const status = effectiveStatus(row, now);
  if (status !== "pending") {
    return renderStatusPage(status);
  }

  const body = `<div class="card">
  <h1>共有内容の最終確認</h1>
  <p class="meta">提案者: ${row.role === "wife" ? "妻" : "夫"} / 対象月: ${escapeHtml(row.month_key)}</p>
  <p class="notice"><strong>まだ共有されていません。</strong><br>下の内容を確認し、「確認して共有する」を押した時だけ、中央集権Botが読める共有領域に登録されます。個人Botとの会話履歴は共有されません。</p>
  ${error ? `<p class="error">${escapeHtml(error)}</p>` : ""}
  ${field("議題", row.title)}
  ${field("状況", row.situation)}
  ${field("感じていること・影響", row.feelings_or_impact)}
  ${field("話し合いたいこと・要望", row.request)}
  ${field("望む結果", row.desired_outcome)}
  <form method="post" action="">
    <input type="hidden" name="content_hash" value="${escapeHtml(row.content_hash)}">
    <label class="check"><input type="checkbox" name="confirm_share" value="yes" required> <span>上記の内容を確認し、中央集権Botに共有することに同意します。生理周期などの特別な個人情報や、話し合いに不要な個人情報が含まれていないことを確認しました。</span></label>
    <div class="actions">
      <button class="cancel" type="submit" name="action" value="cancel" formnovalidate>共有しないで取り消す</button>
      <button class="approve" type="submit" name="action" value="approve">確認して共有する</button>
    </div>
  </form>
  <p class="meta">このURLは共有用の秘密情報です。本人以外に転送しないでください。承認期限を過ぎた場合は、個人Botで新しい下書きを作成してください。</p>
</div>`;
  return shell("共有内容の最終確認", body);
}

export function renderStatusPage(status: string): string {
  const messages: Record<string, [string, string]> = {
    approved: ["共有が完了しました", "この議題は中央集権Botから参照できます。個人Botの会話履歴は共有されていません。"],
    cancelled: ["共有は取り消されました", "この内容は中央集権Botに共有されません。"],
    withdrawn: ["共有は取り消し済みです", "この議題は中央集権Botの参照対象から除外されています。"],
    expired: ["承認期限が切れています", "必要であれば、個人Botで新しい下書きを作成してください。"],
    pending: ["まだ承認されていません", "内容を確認して承認してください。"]
  };
  const [title, message] = messages[status] ?? ["状態を確認できません", "リンクが無効か、すでに処理されています。"];
  const cls = status === "approved" ? "ok" : "notice";
  return shell(title, `<div class="card"><h1>${escapeHtml(title)}</h1><p class="${cls}">${escapeHtml(message)}</p><p class="meta">このページは閉じて構いません。</p></div>`);
}

export function renderInvalidPage(): string {
  return shell("リンクが無効です", `<div class="card"><h1>リンクが無効です</h1><p class="notice">この確認リンクは存在しないか、すでに無効化されています。個人Botで新しい下書きを作成してください。</p></div>`);
}

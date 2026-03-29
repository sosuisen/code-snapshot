import * as vscode from "vscode";
import * as path from "path";

export interface CaptureData {
  highlightedHtml: string;
  lineCount: number;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  relativePath: string;
}

export function captureViaWebview(
  context: vscode.ExtensionContext,
  data: CaptureData
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const panel = vscode.window.createWebviewPanel(
      "codeSnapshotCapture",
      "Code Snapshot",
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      {
        enableScripts: true,
        localResourceRoots: [
          vscode.Uri.file(path.join(context.extensionPath, "dist")),
        ],
      }
    );

    const webviewJsUri = panel.webview.asWebviewUri(
      vscode.Uri.file(path.join(context.extensionPath, "dist", "webview.js"))
    );

    panel.webview.html = getWebviewHtml(webviewJsUri, data);

    const timeout = setTimeout(() => {
      panel.dispose();
      reject(new Error("Capture timed out after 30 seconds"));
    }, 30000);

    panel.webview.onDidReceiveMessage(
      (message) => {
        clearTimeout(timeout);
        panel.dispose();
        if (message.type === "png") {
          const base64 = message.data as string;
          resolve(Buffer.from(base64, "base64"));
        } else if (message.type === "error") {
          reject(new Error(message.data));
        }
      },
      undefined,
      []
    );
  });
}

function getWebviewHtml(
  webviewJsUri: vscode.Uri,
  data: CaptureData
): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <style>
    html, body {
      margin: 0;
      padding: 0;
      background: var(--vscode-editor-background);
      color: var(--vscode-editor-foreground);
      overflow: visible;
    }
  </style>
</head>
<body>
  <div id="capture-root"></div>
  <script>
    window.__captureData = ${JSON.stringify(data)};
  </script>
  <script src="${webviewJsUri}"></script>
</body>
</html>`;
}

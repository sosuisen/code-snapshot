// @ts-check
/// <reference lib="dom" />

import { toPng } from "html-to-image";

const vscode = acquireVsCodeApi();

async function main() {
  try {
    const data = window.__captureData;
    const root = document.getElementById("capture-root");

    // Build the code container — use inline-flex + max-content so the
    // container sizes to its content, not to the Webview viewport width.
    const container = document.createElement("div");
    container.style.display = "inline-flex";
    container.style.width = "max-content";
    container.style.minWidth = "100%";
    container.style.fontFamily = data.fontFamily;
    container.style.fontSize = data.fontSize + "px";
    container.style.lineHeight = data.lineHeight > 0 ? data.lineHeight + "px" : "1.5";
    container.style.background = getComputedStyle(document.body).backgroundColor;
    container.style.padding = "16px";
    container.style.whiteSpace = "pre";
    container.style.boxSizing = "border-box";

    // Line numbers column
    const lineNumbers = document.createElement("div");
    lineNumbers.style.textAlign = "right";
    lineNumbers.style.paddingRight = "16px";
    lineNumbers.style.color = "var(--vscode-editorLineNumber-foreground, #858585)";
    lineNumbers.style.userSelect = "none";
    lineNumbers.style.flexShrink = "0";

    for (let i = 1; i <= data.lineCount; i++) {
      const line = document.createElement("div");
      line.textContent = String(i);
      lineNumbers.appendChild(line);
    }

    // Code column — Shiki HTML output
    const codeColumn = document.createElement("div");
    codeColumn.style.flex = "1";
    codeColumn.style.overflow = "visible";

    // Parse Shiki output: extract the inner content from <pre><code>...</code></pre>
    const temp = document.createElement("div");
    temp.innerHTML = data.highlightedHtml;
    const preElement = temp.querySelector("pre");
    const codeElement = temp.querySelector("code");

    if (preElement && codeElement) {
      // Copy background from Shiki's <pre> if present
      if (preElement.style.backgroundColor) {
        container.style.background = preElement.style.backgroundColor;
      }
      // Move code lines into our column
      codeColumn.innerHTML = codeElement.innerHTML;
    } else {
      codeColumn.innerHTML = data.highlightedHtml;
    }

    // Reset any Shiki <pre> margins
    codeColumn.style.margin = "0";

    // File path header
    const header = document.createElement("div");
    header.textContent = data.relativePath;
    header.style.fontFamily = data.fontFamily;
    header.style.fontSize = (data.fontSize * 0.85) + "px";
    header.style.color = "var(--vscode-editorLineNumber-foreground, #858585)";
    header.style.padding = "8px 16px 4px 16px";
    header.style.background = container.style.background;
    header.style.whiteSpace = "nowrap";

    // Wrap header + code in an outer container
    const outer = document.createElement("div");
    outer.style.display = "inline-block";
    outer.style.width = "max-content";
    outer.style.minWidth = "100%";
    outer.style.background = container.style.background;

    container.appendChild(lineNumbers);
    container.appendChild(codeColumn);
    outer.appendChild(header);
    outer.appendChild(container);
    root.appendChild(outer);

    // Wait a frame for rendering to complete
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await new Promise((resolve) => setTimeout(resolve, 100));

    // Capture as PNG — use scrollWidth/scrollHeight to capture the full
    // content even if it overflows the Webview viewport.
    const dataUrl = await toPng(outer, {
      pixelRatio: 2,
      width: outer.scrollWidth,
      height: outer.scrollHeight,
      backgroundColor: outer.style.background,
    });

    // Strip data URL prefix to get raw base64
    const base64 = dataUrl.replace(/^data:image\/png;base64,/, "");
    vscode.postMessage({ type: "png", data: base64 });
  } catch (err) {
    vscode.postMessage({ type: "error", data: String(err) });
  }
}

main();

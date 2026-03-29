import * as vscode from "vscode";
import { captureActiveEditor } from "./capture";
import { disposeHighlighter } from "./tokenizer";

export function activate(context: vscode.ExtensionContext): void {
  const disposable = vscode.commands.registerCommand(
    "code-snapshot.capture",
    () => captureActiveEditor(context)
  );
  context.subscriptions.push(disposable);
}

export function deactivate(): void {
  disposeHighlighter();
}

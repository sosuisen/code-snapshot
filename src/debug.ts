import * as vscode from "vscode";

const channel = vscode.window.createOutputChannel("Code Snapshot");

export function log(msg: string): void {
  channel.appendLine(msg);
}

export function show(): void {
  channel.show(true);
}

export function clear(): void {
  channel.clear();
}

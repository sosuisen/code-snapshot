import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs";
import { tokenize } from "./tokenizer";
import { captureViaWebview, type CaptureData } from "./webview";

export async function captureActiveEditor(
  context: vscode.ExtensionContext
): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showInformationMessage("No active editor to capture.");
    return;
  }

  const document = editor.document;
  const code = document.getText();
  const languageId = document.languageId;
  const lineCount = document.lineCount;

  // Read editor font settings
  const editorConfig = vscode.workspace.getConfiguration("editor");
  const fontFamily = editorConfig.get<string>("fontFamily", "Consolas, 'Courier New', monospace");
  const fontSize = editorConfig.get<number>("fontSize", 14);
  const rawLineHeight = editorConfig.get<number>("lineHeight", 0);
  // VS Code uses 0 to mean "automatic" (typically 1.5x fontSize)
  const lineHeight = rawLineHeight > 0 ? rawLineHeight : Math.round(fontSize * 1.5);

  if (lineCount > 10000) {
    const proceed = await vscode.window.showWarningMessage(
      `This file has ${lineCount} lines. Capturing may use significant memory. Continue?`,
      "Yes",
      "No"
    );
    if (proceed !== "Yes") {
      return;
    }
  }

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: "Code Snapshot: Capturing...",
      cancellable: false,
    },
    async () => {
      // Detect current theme and try to load its JSON file directly
      const isDark = vscode.window.activeColorTheme.kind === vscode.ColorThemeKind.Dark
        || vscode.window.activeColorTheme.kind === vscode.ColorThemeKind.HighContrast;
      const themePath = resolveCurrentThemePath(isDark);
      const grammars = resolveGrammars(languageId);
      const highlightedHtml = await tokenize(code, languageId, themePath, isDark, grammars);

      // Capture via Webview
      const data: CaptureData = {
        highlightedHtml,
        lineCount,
        fontFamily,
        fontSize,
        lineHeight,
      };

      const pngBuffer = await captureViaWebview(context, data);

      // Determine default filename
      const originalName = document.isUntitled
        ? "untitled"
        : path.basename(document.fileName, path.extname(document.fileName));
      const defaultFilename = `${originalName}-snapshot.png`;

      // Show save dialog
      const uri = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(
          path.join(
            vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "",
            defaultFilename
          )
        ),
        filters: { "PNG Image": ["png"] },
      });

      if (uri) {
        await vscode.workspace.fs.writeFile(uri, pngBuffer);
        vscode.window.showInformationMessage(`Snapshot saved: ${uri.fsPath}`);
      }
    }
  );
}

/**
 * Try to find the JSON file for the current VS Code color theme.
 * Looks up the theme contribution from all installed extensions.
 */
function resolveCurrentThemePath(isDark: boolean): string | null {
  const config = vscode.workspace.getConfiguration("workbench");
  const themeId = config.get<string>("colorTheme", "");

  for (const ext of vscode.extensions.all) {
    const contributes = ext.packageJSON?.contributes;
    if (!contributes?.themes) {
      continue;
    }
    for (const theme of contributes.themes) {
      // Match by label or id
      if (theme.label === themeId || theme.id === themeId) {
        const themePath = path.join(ext.extensionPath, theme.path);
        if (fs.existsSync(themePath)) {
          return themePath;
        }
      }
    }
  }

  return null;
}

export interface GrammarInfo {
  scopeName: string;
  path: string;
  language?: string;
  embeddedLanguages?: Record<string, string>;
}

/**
 * Find TextMate grammars contributed by installed extensions for the given
 * languageId. Returns all grammars that are relevant (the main grammar plus
 * any grammars that may be embedded/referenced).
 */
function resolveGrammars(languageId: string): GrammarInfo[] {
  const grammars: GrammarInfo[] = [];
  const seen = new Set<string>();

  for (const ext of vscode.extensions.all) {
    const contributes = ext.packageJSON?.contributes;
    if (!contributes?.grammars) {
      continue;
    }
    for (const grammar of contributes.grammars) {
      if (!grammar.scopeName || !grammar.path) {
        continue;
      }
      const absPath = path.join(ext.extensionPath, grammar.path);
      if (seen.has(grammar.scopeName) || !fs.existsSync(absPath)) {
        continue;
      }
      // Collect grammars matching the language, or any grammar (for embedded references)
      if (grammar.language === languageId || !grammar.language) {
        seen.add(grammar.scopeName);
        grammars.push({
          scopeName: grammar.scopeName,
          path: absPath,
          language: grammar.language,
          embeddedLanguages: grammar.embeddedLanguages,
        });
      }
    }
  }

  return grammars;
}

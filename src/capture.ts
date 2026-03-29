import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs";
import { tokenize, type SemanticToken } from "./tokenizer";
import { captureViaWebview, type CaptureData } from "./webview";

export interface GrammarInfo {
  scopeName: string;
  path: string;
  language?: string;
  embeddedLanguages?: Record<string, string>;
}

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
      const isDark = vscode.window.activeColorTheme.kind === vscode.ColorThemeKind.Dark
        || vscode.window.activeColorTheme.kind === vscode.ColorThemeKind.HighContrast;
      const themePath = resolveCurrentThemePath(isDark);
      const grammars = resolveGrammars(languageId);

      // Get semantic tokens from VS Code (language server must be running)
      const semanticTokens = await resolveSemanticTokens(document, themePath);

      const highlightedHtml = await tokenize(
        code, languageId, themePath, isDark, grammars, semanticTokens
      );

      const data: CaptureData = {
        highlightedHtml,
        lineCount,
        fontFamily,
        fontSize,
        lineHeight,
      };

      const pngBuffer = await captureViaWebview(context, data);

      const originalName = document.isUntitled
        ? "untitled"
        : path.basename(document.fileName, path.extname(document.fileName));
      const defaultFilename = `${originalName}-snapshot.png`;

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

function resolveCurrentThemePath(isDark: boolean): string | null {
  const config = vscode.workspace.getConfiguration("workbench");
  const themeId = config.get<string>("colorTheme", "");

  for (const ext of vscode.extensions.all) {
    const contributes = ext.packageJSON?.contributes;
    if (!contributes?.themes) {
      continue;
    }
    for (const theme of contributes.themes) {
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

/**
 * Fetch semantic tokens from VS Code and resolve their colors using the theme.
 */
async function resolveSemanticTokens(
  document: vscode.TextDocument,
  themePath: string | null
): Promise<SemanticToken[]> {
  const result: SemanticToken[] = [];

  try {
    const legend = await vscode.commands.executeCommand<vscode.SemanticTokensLegend>(
      "vscode.provideDocumentSemanticTokensLegend", document.uri
    );
    if (!legend) {
      return result;
    }

    const tokens = await vscode.commands.executeCommand<vscode.SemanticTokens>(
      "vscode.provideDocumentSemanticTokens", document.uri
    );
    if (!tokens || !tokens.data) {
      return result;
    }

    // Read semantic token color map from theme
    const colorMap = readSemanticTokenColors(themePath);
    if (colorMap.size === 0) {
      return result;
    }

    // Decode delta-encoded tokens: each token is 5 ints
    // [deltaLine, deltaStartChar, length, tokenType, tokenModifiers]
    const data = tokens.data;
    let line = 0;
    let startChar = 0;

    for (let i = 0; i < data.length; i += 5) {
      const deltaLine = data[i];
      const deltaStart = data[i + 1];
      const length = data[i + 2];
      const typeIndex = data[i + 3];
      const modifierBits = data[i + 4];

      if (deltaLine > 0) {
        line += deltaLine;
        startChar = deltaStart;
      } else {
        startChar += deltaStart;
      }

      const typeName = legend.tokenTypes[typeIndex];
      if (!typeName) {
        continue;
      }

      // Collect active modifiers
      const modifiers: string[] = [];
      for (let bit = 0; bit < legend.tokenModifiers.length; bit++) {
        if (modifierBits & (1 << bit)) {
          modifiers.push(legend.tokenModifiers[bit]);
        }
      }

      // Resolve color: try "type.modifier" first, then "type"
      let color: string | undefined;
      for (const mod of modifiers) {
        color = colorMap.get(`${typeName}.${mod}`);
        if (color) {
          break;
        }
      }
      if (!color) {
        color = colorMap.get(typeName);
      }
      if (!color) {
        continue;
      }

      result.push({ line, startChar, length, color });
    }
  } catch {
    // Semantic tokens not available (no language server, etc.)
  }

  return result;
}

/**
 * Read `semanticTokenColors` from the theme JSON file and any parent themes
 * it includes.
 */
function readSemanticTokenColors(themePath: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!themePath) {
    return map;
  }

  try {
    const visited = new Set<string>();
    loadThemeColors(themePath, map, visited);
  } catch {
    // Ignore read errors
  }

  return map;
}

function loadThemeColors(
  themePath: string,
  map: Map<string, string>,
  visited: Set<string>
): void {
  if (visited.has(themePath) || !fs.existsSync(themePath)) {
    return;
  }
  visited.add(themePath);

  const themeJson = JSON.parse(fs.readFileSync(themePath, "utf-8"));

  // Follow "include" chain (parent theme)
  if (themeJson.include) {
    const parentPath = path.resolve(path.dirname(themePath), themeJson.include);
    loadThemeColors(parentPath, map, visited);
  }

  // Read semanticTokenColors — child theme entries override parent
  const stc = themeJson.semanticTokenColors;
  if (stc && typeof stc === "object") {
    for (const [key, value] of Object.entries(stc)) {
      if (typeof value === "string") {
        map.set(key, value);
      } else if (value && typeof value === "object" && "foreground" in (value as any)) {
        map.set(key, (value as any).foreground);
      }
    }
  }
}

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

      // Log sample tokens with actual text for position verification
      const lines = code.split("\n");
      debugLog("\n--- Sample semantic tokens (first 20) ---");
      for (let i = 0; i < Math.min(20, semanticTokens.length); i++) {
        const st = semanticTokens[i];
        const lineText = lines[st.line] || "";
        const actual = lineText.substring(st.startChar, st.startChar + st.length);
        debugLog(
          `  L${st.line}:${st.startChar} len=${st.length} color=${st.color} text="${actual}"`
        );
      }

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
import { log as debugLog, clear as debugClear, show as debugShow } from "./debug";

async function resolveSemanticTokens(
  document: vscode.TextDocument,
  themePath: string | null
): Promise<SemanticToken[]> {
  const result: SemanticToken[] = [];

  try {
    debugClear();
    debugShow();

    let legend: vscode.SemanticTokensLegend | undefined;
    try {
      legend = await vscode.commands.executeCommand<vscode.SemanticTokensLegend>(
        "vscode.provideDocumentSemanticTokensLegend", document.uri
      );
    } catch (e) {
      debugLog(`[ERROR] Legend command failed: ${e}`);
      return result;
    }
    if (!legend) {
      debugLog("[WARN] No semantic tokens legend available.");
      return result;
    }
    debugLog(`Legend: ${legend.tokenTypes.length} types [${legend.tokenTypes.join(", ")}]`);
    debugLog(`Legend modifiers: [${legend.tokenModifiers.join(", ")}]`);

    let tokens: vscode.SemanticTokens | undefined;
    try {
      tokens = await vscode.commands.executeCommand<vscode.SemanticTokens>(
        "vscode.provideDocumentSemanticTokens", document.uri
      );
    } catch (e) {
      debugLog(`[ERROR] Tokens command failed: ${e}`);
      return result;
    }
    if (!tokens || !tokens.data) {
      debugLog(`[WARN] No semantic tokens data.`);
      return result;
    }
    debugLog(`Semantic tokens: ${tokens.data.length / 5} tokens`);

    // Read semantic token color maps from theme
    const { explicit: explicitMap, fallback: fallbackMap } = readSemanticTokenColors(themePath);
    const colorMap = new Map([...fallbackMap, ...explicitMap]);
    debugLog(`Theme path: ${themePath ?? "null"}`);
    debugLog(`Color map (${colorMap.size} entries):`);
    for (const [key, color] of colorMap.entries()) {
      debugLog(`  "${key}" => ${color}`);
    }

    if (colorMap.size === 0) {
      debugLog("[WARN] Color map is empty — no colors to apply.");
      return result;
    }

    // Decode delta-encoded tokens
    const data = tokens.data;
    let line = 0;
    let startChar = 0;
    const unmatchedTypes = new Set<string>();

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
      let isExplicit = false;
      for (const mod of modifiers) {
        const key = `${typeName}.${mod}`;
        color = colorMap.get(key);
        if (color) {
          isExplicit = explicitMap.has(key);
          break;
        }
      }
      if (!color) {
        color = colorMap.get(typeName);
        if (color) {
          isExplicit = explicitMap.has(typeName);
        }
      }
      if (!color) {
        unmatchedTypes.add(typeName + (modifiers.length ? `.${modifiers.join(".")}` : ""));
        continue;
      }

      // Force override when:
      // 1. Theme has explicit semanticTokenColors entry, OR
      // 2. Token type provides semantic info TextMate can't distinguish
      const force = isExplicit || SEMANTIC_ONLY_TYPES.has(typeName);
      result.push({ line, startChar, length, color, force });
    }

    debugLog(`\nResolved: ${result.length}/${data.length / 5} tokens`);
    if (unmatchedTypes.size > 0) {
      debugLog(`Unmatched types: ${Array.from(unmatchedTypes).join(", ")}`);
    }

  } catch (e) {
    debugLog(`[ERROR] Unexpected: ${e}`);
  }

  return result;
}

/**
 * Build a color map for semantic token types.
 *
 * Strategy:
 * 1. Read `semanticTokenColors` from the theme JSON (direct mappings)
 * 2. For token types not in `semanticTokenColors`, map them to TextMate scopes
 *    (VS Code's built-in mapping) and look up in the theme's `tokenColors` array.
 */
function readSemanticTokenColors(themePath: string | null): {
  explicit: Map<string, string>;
  fallback: Map<string, string>;
} {
  const explicit = new Map<string, string>();
  const fallback = new Map<string, string>();
  if (!themePath) {
    return { explicit, fallback };
  }

  try {
    const semanticColors: Record<string, string> = {};
    const tokenColorRules: Array<{ scopes: string[]; foreground: string }> = [];
    const visited = new Set<string>();
    loadThemeData(themePath, semanticColors, tokenColorRules, visited);

    // 1. Direct semanticTokenColors entries (explicit — always override)
    for (const [key, color] of Object.entries(semanticColors)) {
      explicit.set(key, color);
    }

    // 2. TextMate scope fallback (only override default-colored tokens)
    for (const [semType, tmScopes] of Object.entries(SEMANTIC_TO_TM_SCOPES)) {
      if (explicit.has(semType)) {
        continue;
      }
      const color = resolveTextMateColor(tmScopes, tokenColorRules);
      if (color) {
        fallback.set(semType, color);
      }
    }

    // 3. Modifier variants
    for (const [semKey, tmScopes] of Object.entries(SEMANTIC_MODIFIER_TM_SCOPES)) {
      if (explicit.has(semKey)) {
        continue;
      }
      const color = resolveTextMateColor(tmScopes, tokenColorRules);
      if (color) {
        fallback.set(semKey, color);
      }
    }
  } catch {
    // Ignore read errors
  }

  return { explicit, fallback };
}

/**
 * Token types that provide semantic information TextMate grammars can't
 * distinguish (e.g. class name vs variable name in the same scope).
 * For these types, fallback colors always override Shiki's base color.
 */
const SEMANTIC_ONLY_TYPES = new Set([
  "namespace", "type", "struct", "class", "interface", "enum",
  "typeParameter", "variable", "parameter", "property",
  "enumMember", "event", "decorator", "label",
  "annotation", "record", "recordComponent",
]);

/**
 * VS Code's built-in mapping: semantic token type → TextMate scopes.
 * When a theme has no explicit `semanticTokenColors` entry, VS Code uses
 * these TextMate scopes to resolve colors from `tokenColors`.
 */
const SEMANTIC_TO_TM_SCOPES: Record<string, string[]> = {
  comment: ["comment"],
  string: ["string"],
  keyword: ["keyword"],
  number: ["constant.numeric"],
  regexp: ["string.regexp"],
  operator: ["keyword.operator"],
  namespace: ["entity.name.namespace"],
  type: ["entity.name.type", "support.type"],
  struct: ["entity.name.type.struct"],
  class: ["entity.name.type.class", "support.class"],
  interface: ["entity.name.type.interface"],
  enum: ["entity.name.type.enum"],
  typeParameter: ["entity.name.type.parameter"],
  function: ["entity.name.function", "support.function"],
  method: ["entity.name.function.member", "support.function"],
  macro: ["entity.name.function.macro"],
  variable: ["variable.other.readwrite", "entity.name.variable"],
  parameter: ["variable.parameter"],
  property: ["variable.other.property"],
  enumMember: ["variable.other.enummember"],
  event: ["variable.other.event"],
  decorator: ["entity.name.decorator"],
  label: ["entity.name.label"],
  modifier: ["storage.modifier", "keyword"],
  annotation: ["storage.type.annotation", "meta.annotation"],
  annotationMember: ["entity.name.function"],
  record: ["entity.name.type.record", "entity.name.type.class"],
  recordComponent: ["variable.parameter"],
};

/**
 * Modifier-qualified semantic types → TextMate scopes.
 */
const SEMANTIC_MODIFIER_TM_SCOPES: Record<string, string[]> = {
  "variable.readonly": ["variable.other.constant"],
  "variable.defaultLibrary": ["support.variable"],
  "property.readonly": ["variable.other.constant.property"],
  "function.defaultLibrary": ["support.function"],
  "method.defaultLibrary": ["support.function"],
  "type.defaultLibrary": ["support.type"],
  "class.defaultLibrary": ["support.class"],
};

function loadThemeData(
  themePath: string,
  semanticColors: Record<string, string>,
  tokenColorRules: Array<{ scopes: string[]; foreground: string }>,
  visited: Set<string>
): void {
  if (visited.has(themePath) || !fs.existsSync(themePath)) {
    return;
  }
  visited.add(themePath);

  const themeJson = JSON.parse(fs.readFileSync(themePath, "utf-8"));

  // Follow "include" chain (parent theme first, child overrides)
  if (themeJson.include) {
    const parentPath = path.resolve(path.dirname(themePath), themeJson.include);
    loadThemeData(parentPath, semanticColors, tokenColorRules, visited);
  }

  // Collect semanticTokenColors
  const stc = themeJson.semanticTokenColors;
  if (stc && typeof stc === "object") {
    for (const [key, value] of Object.entries(stc)) {
      if (typeof value === "string") {
        semanticColors[key] = value;
      } else if (value && typeof value === "object" && "foreground" in (value as any)) {
        semanticColors[key] = (value as any).foreground;
      }
    }
  }

  // Collect tokenColors (TextMate rules)
  const tc = themeJson.tokenColors;
  if (Array.isArray(tc)) {
    for (const rule of tc) {
      const fg = rule?.settings?.foreground;
      if (!fg) {
        continue;
      }
      const scope = rule.scope;
      let scopes: string[];
      if (typeof scope === "string") {
        scopes = scope.split(",").map((s: string) => s.trim());
      } else if (Array.isArray(scope)) {
        scopes = scope;
      } else {
        continue;
      }
      tokenColorRules.push({ scopes, foreground: fg });
    }
  }
}

/**
 * Find the best matching color for a set of TextMate scopes in the theme's
 * tokenColors rules. Uses longest-prefix matching.
 */
function resolveTextMateColor(
  targetScopes: string[],
  rules: Array<{ scopes: string[]; foreground: string }>
): string | null {
  let bestColor: string | null = null;
  let bestSpecificity = -1;

  for (const rule of rules) {
    for (const ruleScope of rule.scopes) {
      for (const target of targetScopes) {
        // TextMate rule: ruleScope matches if it is equal to or a prefix of
        // the target scope. More specific (longer) rule scopes win.
        if (target === ruleScope || target.startsWith(ruleScope + ".")) {
          const specificity = ruleScope.length;
          if (specificity > bestSpecificity) {
            bestSpecificity = specificity;
            bestColor = rule.foreground;
          }
        }
      }
    }
  }

  return bestColor;
}

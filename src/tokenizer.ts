import { createHighlighter, type Highlighter, type BundledLanguage, type ThemedToken } from "shiki";
import type { GrammarInfo } from "./capture";
import * as fs from "fs";
import * as path from "path";

let highlighter: Highlighter | undefined;
let loadedThemePath: string | undefined;
let loadedGrammarKey: string | undefined;

const CUSTOM_THEME_NAME = "vscode-current";

export interface SemanticToken {
  line: number;      // 0-based
  startChar: number; // 0-based
  length: number;
  color: string;     // CSS hex color
  explicit: boolean; // true = from theme's semanticTokenColors, false = TextMate fallback
}

export async function tokenize(
  code: string,
  languageId: string,
  themePath: string | null,
  isDark: boolean,
  grammars: GrammarInfo[],
  semanticTokens: SemanticToken[]
): Promise<string> {
  const useCustomTheme = themePath && fs.existsSync(themePath);
  const grammarKey = grammars.map((g) => g.scopeName).sort().join(",");

  // Recreate highlighter if theme or grammars changed
  if (
    (useCustomTheme && loadedThemePath !== themePath) ||
    (grammarKey && loadedGrammarKey !== grammarKey)
  ) {
    if (highlighter) {
      highlighter.dispose();
      highlighter = undefined;
    }
  }

  if (!highlighter) {
    const themes: any[] = ["dark-plus", "light-plus"];

    if (useCustomTheme) {
      const themeJson = loadAndMergeTheme(themePath);
      themeJson.name = CUSTOM_THEME_NAME;
      themes.push(themeJson);
      loadedThemePath = themePath;
    }

    highlighter = await createHighlighter({
      themes,
      langs: [],
    });

    loadedGrammarKey = grammarKey;
  }

  // Load grammar
  const hasCustomGrammar = await tryLoadCustomGrammar(highlighter, languageId, grammars);
  if (!hasCustomGrammar) {
    try {
      await highlighter.loadLanguage(languageId as BundledLanguage);
    } catch {
      await highlighter.loadLanguage("text" as BundledLanguage);
    }
  }

  const theme = useCustomTheme
    ? CUSTOM_THEME_NAME
    : isDark ? "dark-plus" : "light-plus";

  // Get structured tokens from Shiki (not HTML)
  const result = highlighter.codeToTokens(code, { lang: languageId as any, theme });
  const bg = result.bg || (isDark ? "#1E1E1E" : "#FFFFFF");
  const fg = result.fg || (isDark ? "#D4D4D4" : "#000000");

  // Merge semantic tokens on top of Shiki tokens
  const mergedLines = mergeSemanticTokens(result.tokens, semanticTokens, fg);

  // Debug: log line 4 tokens before and after merge
  const debugLine = 18; // 0-based (= line 19 in editor)
  if (result.tokens.length > debugLine) {
    const { log } = require("./debug");
    log(`\n--- Shiki tokens for line ${debugLine} (BEFORE merge) ---`);
    let pos = 0;
    for (const t of result.tokens[debugLine]) {
      log(`  pos=${pos} len=${t.content.length} color=${t.color} text="${t.content}"`);
      pos += t.content.length;
    }
    log(`--- Merged tokens for line ${debugLine} (AFTER merge) ---`);
    pos = 0;
    for (const t of mergedLines[debugLine]) {
      log(`  pos=${pos} len=${t.content.length} color=${t.color} text="${t.content}"`);
      pos += t.content.length;
    }
  }

  // Build HTML
  return buildHtml(mergedLines, bg, fg);
}

/**
 * Merge semantic token colors into Shiki's token array.
 * Semantic tokens override Shiki token colors at the character level.
 */
function mergeSemanticTokens(
  shikiLines: ThemedToken[][],
  semanticTokens: SemanticToken[],
  fg: string
): ThemedToken[][] {
  if (semanticTokens.length === 0) {
    return shikiLines;
  }

  // Index semantic tokens by line for fast lookup
  const byLine = new Map<number, SemanticToken[]>();
  for (const st of semanticTokens) {
    let arr = byLine.get(st.line);
    if (!arr) {
      arr = [];
      byLine.set(st.line, arr);
    }
    arr.push(st);
  }

  const result: ThemedToken[][] = [];

  for (let lineIdx = 0; lineIdx < shikiLines.length; lineIdx++) {
    const lineTokens = shikiLines[lineIdx];
    const lineSemantic = byLine.get(lineIdx);

    if (!lineSemantic || lineSemantic.length === 0) {
      result.push(lineTokens);
      continue;
    }

    const merged = splitAndOverlay(lineTokens, lineSemantic, fg);
    result.push(merged);
  }

  return result;
}

/**
 * Split Shiki tokens where semantic tokens overlap and apply semantic colors.
 *
 * - Explicit semantic colors (from theme's semanticTokenColors): always override
 * - Fallback colors (from TextMate scope mapping): only override when Shiki
 *   used the default foreground (meaning TextMate didn't specifically color it)
 */
function splitAndOverlay(
  tokens: ThemedToken[],
  semantics: SemanticToken[],
  fg: string
): ThemedToken[] {
  // Build character-level maps for color and explicitness
  const charColors = new Map<number, string>();
  const charExplicit = new Map<number, boolean>();
  for (const st of semantics) {
    for (let i = st.startChar; i < st.startChar + st.length; i++) {
      charColors.set(i, st.color);
      charExplicit.set(i, st.explicit);
    }
  }

  const result: ThemedToken[] = [];
  let charPos = 0;

  for (const token of tokens) {
    const content = token.content;
    const baseColor = token.color || "";

    // Check if any character in this token has an applicable semantic override
    // Fallback (non-explicit) colors only override when Shiki used the default
    // foreground, meaning TextMate didn't assign a specific color.
    const isDefaultColor = !baseColor || baseColor.toLowerCase() === fg.toLowerCase();

    let hasOverride = false;
    for (let i = 0; i < content.length; i++) {
      if (charColors.has(charPos + i)) {
        const isExplicit = charExplicit.get(charPos + i) ?? false;
        if (isExplicit || isDefaultColor) {
          hasOverride = true;
          break;
        }
      }
    }

    if (!hasOverride) {
      result.push(token);
      charPos += content.length;
      continue;
    }

    // Split token into segments with same color
    let segStart = 0;
    let segColor = resolveCharColor(charPos, baseColor, isDefaultColor);

    for (let i = 1; i <= content.length; i++) {
      const curColor = i < content.length
        ? resolveCharColor(charPos + i, baseColor, isDefaultColor)
        : null; // sentinel to flush last segment

      if (curColor !== segColor) {
        result.push({
          ...token,
          content: content.substring(segStart, i),
          color: segColor,
        });
        segStart = i;
        if (curColor !== null) {
          segColor = curColor;
        }
      }
    }

    function resolveCharColor(pos: number, base: string, isDefault: boolean): string {
      const semColor = charColors.get(pos);
      if (!semColor) {
        return base;
      }
      const isExplicit = charExplicit.get(pos) ?? false;
      // Explicit (from semanticTokenColors): always override
      // Fallback (from TextMate mapping): only override default-colored tokens
      if (isExplicit || isDefault) {
        return semColor;
      }
      return base;
    }

    charPos += content.length;
  }

  return result;
}

function buildHtml(
  lines: ThemedToken[][],
  bg: string,
  fg: string
): string {
  const escaped = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  let html = `<pre style="background-color:${bg};color:${fg}" tabindex="0"><code>`;

  for (let i = 0; i < lines.length; i++) {
    html += `<span class="line">`;
    for (const token of lines[i]) {
      const color = token.color;
      if (color && color !== fg) {
        html += `<span style="color:${color}">${escaped(token.content)}</span>`;
      } else {
        html += escaped(token.content);
      }
    }
    html += `</span>`;
    if (i < lines.length - 1) {
      html += "\n";
    }
  }

  html += `</code></pre>`;
  return html;
}

async function tryLoadCustomGrammar(
  hl: Highlighter,
  languageId: string,
  grammars: GrammarInfo[]
): Promise<boolean> {
  const primary = grammars.find((g) => g.language === languageId);
  if (!primary) {
    return false;
  }

  try {
    const loaded = hl.getLoadedLanguages();
    if (loaded.includes(languageId)) {
      return true;
    }

    // Load embedded grammars first
    for (const g of grammars) {
      if (g.language && g.language !== languageId) {
        continue;
      }
      if (g === primary) {
        continue;
      }
      try {
        const content = JSON.parse(fs.readFileSync(g.path, "utf-8"));
        await hl.loadLanguage({
          ...content,
          name: g.scopeName,
          scopeName: g.scopeName,
        });
      } catch {
        // Skip
      }
    }

    const content = JSON.parse(fs.readFileSync(primary.path, "utf-8"));
    await hl.loadLanguage({
      ...content,
      name: languageId,
      scopeName: primary.scopeName,
    });

    return true;
  } catch {
    return false;
  }
}

/**
 * Load a VS Code theme JSON and recursively merge its `include` chain.
 * Parent tokenColors come first (child overrides parent).
 */
function loadAndMergeTheme(themePath: string): any {
  const visited = new Set<string>();
  return mergeThemeChain(themePath, visited);
}

function mergeThemeChain(themePath: string, visited: Set<string>): any {
  if (visited.has(themePath) || !fs.existsSync(themePath)) {
    return {};
  }
  visited.add(themePath);

  const theme = JSON.parse(fs.readFileSync(themePath, "utf-8"));

  if (!theme.include) {
    return theme;
  }

  // Load parent theme
  const parentPath = path.resolve(path.dirname(themePath), theme.include);
  const parent = mergeThemeChain(parentPath, visited);

  // Merge: parent is the base, child overrides
  const merged: any = { ...parent };

  // Child's top-level properties override parent (except tokenColors which merge)
  for (const key of Object.keys(theme)) {
    if (key === "include") {
      continue;
    }
    if (key === "tokenColors") {
      // Concatenate: parent rules first, then child overrides
      merged.tokenColors = [
        ...(parent.tokenColors || []),
        ...(theme.tokenColors || []),
      ];
    } else if (key === "colors") {
      // Merge colors object (child overrides parent)
      merged.colors = { ...(parent.colors || {}), ...(theme.colors || {}) };
    } else if (key === "semanticTokenColors") {
      merged.semanticTokenColors = {
        ...(parent.semanticTokenColors || {}),
        ...(theme.semanticTokenColors || {}),
      };
    } else {
      merged[key] = theme[key];
    }
  }

  // Remove include from merged result
  delete merged.include;

  return merged;
}

export function disposeHighlighter(): void {
  if (highlighter) {
    highlighter.dispose();
    highlighter = undefined;
    loadedThemePath = undefined;
    loadedGrammarKey = undefined;
  }
}

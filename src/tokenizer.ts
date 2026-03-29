import { createHighlighter, type Highlighter, type BundledLanguage } from "shiki";
import type { GrammarInfo } from "./capture";
import * as fs from "fs";

let highlighter: Highlighter | undefined;
let loadedThemePath: string | undefined;
let loadedGrammarKey: string | undefined;

const CUSTOM_THEME_NAME = "vscode-current";

export async function tokenize(
  code: string,
  languageId: string,
  themePath: string | null,
  isDark: boolean,
  grammars: GrammarInfo[]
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
      const themeJson = JSON.parse(fs.readFileSync(themePath, "utf-8"));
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

  // Try to load custom grammar from installed extensions
  const hasCustomGrammar = await tryLoadCustomGrammar(
    highlighter,
    languageId,
    grammars
  );

  if (!hasCustomGrammar) {
    // Fall back to Shiki's built-in grammar
    let lang: BundledLanguage;
    try {
      lang = languageId as BundledLanguage;
      await highlighter.loadLanguage(lang);
    } catch {
      lang = "text" as BundledLanguage;
      await highlighter.loadLanguage(lang);
    }
  }

  const theme = useCustomTheme
    ? CUSTOM_THEME_NAME
    : isDark
      ? "dark-plus"
      : "light-plus";

  const html = highlighter.codeToHtml(code, {
    lang: languageId,
    theme,
  });

  return html;
}

async function tryLoadCustomGrammar(
  hl: Highlighter,
  languageId: string,
  grammars: GrammarInfo[]
): Promise<boolean> {
  // Find the primary grammar for this language
  const primary = grammars.find((g) => g.language === languageId);
  if (!primary) {
    return false;
  }

  try {
    // Check if already loaded
    const loaded = hl.getLoadedLanguages();
    if (loaded.includes(languageId)) {
      return true;
    }

    // Load embedded grammars first (grammars without a language assignment)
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
        // Skip grammars that fail to load
      }
    }

    // Load the primary grammar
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

export function disposeHighlighter(): void {
  if (highlighter) {
    highlighter.dispose();
    highlighter = undefined;
    loadedThemePath = undefined;
    loadedGrammarKey = undefined;
  }
}

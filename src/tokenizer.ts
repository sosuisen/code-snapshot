import { createHighlighter, type Highlighter, type BundledLanguage } from "shiki";
import * as fs from "fs";

let highlighter: Highlighter | undefined;
let loadedThemePath: string | undefined;

const CUSTOM_THEME_NAME = "vscode-current";

export async function tokenize(
  code: string,
  languageId: string,
  themePath: string | null,
  isDark: boolean
): Promise<string> {
  const useCustomTheme = themePath && fs.existsSync(themePath);

  // Recreate highlighter if theme file changed
  if (useCustomTheme && loadedThemePath !== themePath) {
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
  }

  let lang: BundledLanguage;
  try {
    lang = languageId as BundledLanguage;
    await highlighter.loadLanguage(lang);
  } catch {
    lang = "text" as BundledLanguage;
    await highlighter.loadLanguage(lang);
  }

  const theme = useCustomTheme
    ? CUSTOM_THEME_NAME
    : isDark ? "dark-plus" : "light-plus";

  const html = highlighter.codeToHtml(code, {
    lang,
    theme,
  });

  return html;
}

export function disposeHighlighter(): void {
  if (highlighter) {
    highlighter.dispose();
    highlighter = undefined;
    loadedThemePath = undefined;
  }
}

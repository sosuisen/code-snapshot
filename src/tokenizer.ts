import { createHighlighter, type Highlighter, type BundledLanguage } from "shiki";

let highlighter: Highlighter | undefined;

export async function tokenize(
  code: string,
  languageId: string
): Promise<string> {
  if (!highlighter) {
    highlighter = await createHighlighter({
      themes: ["dark-plus", "light-plus"],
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

  const html = highlighter.codeToHtml(code, {
    lang,
    themes: {
      dark: "dark-plus",
      light: "light-plus",
    },
  });

  return html;
}

export function disposeHighlighter(): void {
  if (highlighter) {
    highlighter.dispose();
    highlighter = undefined;
  }
}

# Code Snapshot

Capture the active editor as a syntax-highlighted PNG image — complete with line numbers, theme colors, and your editor's font settings.

## Usage

1. Open any file in VS Code
2. Open Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`)
3. Run **Code Snapshot: Capture as PNG**
4. Choose where to save the image

## Features

- Full-file capture with syntax highlighting
- Matches your current VS Code theme colors (dark and light)
- Reflects semantic highlighting from language servers (e.g. Red Hat Java)
- Includes line numbers
- Uses your editor's font family, size, and line height
- High-DPI output (2x pixel ratio)

## Requirements

- VS Code 1.85.0 or later

## Build & Install

```bash
# Install dependencies
npm install

# Build
npm run build

# Package as VSIX
npx @vscode/vsce package --allow-missing-repository

# Install to VS Code
code --install-extension code-snapshot-0.0.1.vsix
```

## Development

```bash
# Open this folder in VS Code, then press F5 to launch Extension Development Host
code F:/Utils/code-snapshot
```

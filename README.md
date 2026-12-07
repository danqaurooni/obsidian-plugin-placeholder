# Placeholder

Greyed-out hints for Obsidian templates. A hint shows until you type, then the text you type replaces it. Hold a key to glimpse the template the note came from.

## Syntax

```
## Argument
(i)State the core claim in two sentences.(i)
```

The default markers are `(i)` … `(i)`. You can change them in **Settings → Placeholder → Syntax**. When you apply a new syntax, a dialog counts the existing placeholders and asks whether to rewrite them across the vault.

A placeholder can't span a blank line, and an empty one (`(i)(i)`) is ignored.

## Behaviour

| Where | What you see |
| --- | --- |
| Live Preview | Grey hint, markers hidden. The cursor treats it as one unit. Typing or pasting replaces it, and Backspace deletes it whole. |
| Source mode | Markers dimmed and editable as plain text |
| Templates folder | Same as Source mode, so you can write and edit hints |
| Reading view | Grey hint, no markers |

## Glimpse

Hold the glimpse key (default **Ctrl + Option + G**, changeable in settings) to cover the note with its template, rendered read-only. Release the key to return. The note itself is never changed.

Glimpse finds the template through a frontmatter property (default `template`):

```yaml
template: "[[literature-note]]"
```

Put that line in the template's own frontmatter so every note made from it inherits the link. For an existing note, run **Placeholder: Link note to template**. Frontmatter and Templater tags (`<% … %>`) are left out of the glimpse.

## Build

```
npm install
npm run build   # → main.js
```

Copy `main.js`, `manifest.json` and `styles.css` to `<vault>/.obsidian/plugins/placeholder/`.

## Known limits (v0.1)

- In Reading view, a hint is only styled if it sits in one text run. A hint containing formatting such as `**bold**` shows raw.
- Multi-cursor edits inside a placeholder don't replace it.
- With a Cmd-based glimpse key on macOS, glimpse ends only when you release Cmd.

# Ghost Writer

Ghost text for Obsidian templates: greyed-out hints. A hint shows until you type, then the text you type replaces it. Hold a key to glimpse the template the note came from.

## Syntax

```
## Argument
%%? State the core claim in two sentences. %%
```

The default markers are `%%?` … `%%`: an Obsidian comment flagged with `?`. Ordinary `%% comments %%` are left alone, and if the plugin is off, Obsidian still treats ghost text as a comment. You can change them in **Settings → Ghost Writer → Syntax**. When you apply a new syntax, a dialog counts the existing placeholders and asks whether to rewrite them across the vault.

A placeholder can't span a blank line, and an empty one (`%%?%%`) is ignored.

## Behaviour

| Where | What you see |
| --- | --- |
| Live Preview | Grey hint, markers hidden. The cursor treats it as one unit. Typing or pasting replaces it, and Backspace deletes it whole. |
| Source mode | Markers dimmed and editable as plain text |
| Templates folder | Same as Source mode, so you can write and edit hints |
| Reading view | Hidden, as Obsidian hides all comments |

## Appearance

You can set the ghost text's colour (or use the theme's faint text colour), opacity, italic, bold and underline in **Settings → Ghost Writer → Appearance**. A preview line shows the result.

## Glimpse

Hold the glimpse key (default **Ctrl + Option + G**, changeable in settings). In the editor, the body of each section is swapped in place for that section's ghost text from the template; headings and properties stay put, and sections the template doesn't have keep your text. In Reading view, the template covers the whole note instead. Release the key to return. The note itself is never changed.

Glimpse finds the template in two ways. First, through a frontmatter property (default `template`):

```yaml
template: "[[literature-note]]"
```

Put that line in the template's own frontmatter so every note made from it inherits the link. For an existing note, run **Ghost Writer: Link note to template**. Without the property, glimpse picks the template in your templates folder whose headings the note shares, if the note has at least half of them. Frontmatter and Templater tags (`<% … %>`) are left out of the glimpse.

## Build

```
npm install
npm run build   # → main.js
```

Copy `main.js`, `manifest.json` and `styles.css` to `<vault>/.obsidian/plugins/ghost-writer/`.

## Known limits (v0.2)

- In Reading view, a hint is only styled if it sits in one text run. A hint containing formatting such as `**bold**` shows raw.
- Multi-cursor edits inside a placeholder don't replace it.
- With a Cmd-based glimpse key on macOS, glimpse ends only when you release Cmd.

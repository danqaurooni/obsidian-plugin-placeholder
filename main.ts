import {
	App,
	Component,
	FuzzySuggestModal,
	MarkdownRenderer,
	MarkdownView,
	Modal,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	TFile,
	editorInfoField,
	editorLivePreviewField,
} from "obsidian";
import {
	EditorState,
	RangeSetBuilder,
	StateEffect,
	StateField,
	Text as DocText,
	Transaction,
} from "@codemirror/state";
import {
	Decoration,
	DecorationSet,
	EditorView,
	ViewPlugin,
	ViewUpdate,
	WidgetType,
} from "@codemirror/view";

// ───────────────────────── settings ─────────────────────────

interface HoldKey {
	code: string; // KeyboardEvent.code, layout-independent (Option on macOS changes .key)
	ctrl: boolean;
	alt: boolean;
	shift: boolean;
	meta: boolean;
}

interface GhostWriterSettings {
	open: string;
	close: string;
	templateProperty: string;
	templatesFolder: string;
	glimpseKey: HoldKey;
	color: string; // "" = theme's faint text colour
	opacity: number; // 0.2–1
	italic: boolean;
	bold: boolean;
	underline: "none" | "dotted" | "dashed" | "solid";
}

const DEFAULT_SETTINGS: GhostWriterSettings = {
	open: "%%?",
	close: "%%",
	templateProperty: "template",
	templatesFolder: "Templates",
	color: "",
	opacity: 1,
	italic: true,
	bold: false,
	underline: "none",
	glimpseKey: { code: "KeyG", ctrl: true, alt: true, shift: false, meta: false },
};

// ───────────────────────── syntax ─────────────────────────

interface Syntax {
	open: string;
	close: string;
	re: RegExp;
}

interface Placeholder {
	from: number;
	to: number;
	hintFrom: number;
	hintTo: number;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Non-greedy, non-empty, and never across a blank line (limits damage from stray markers). */
function makeSyntax(open: string, close: string): Syntax {
	const re = new RegExp(
		`${escapeRe(open)}((?:(?!\\n[ \\t]*\\n)[\\s\\S])+?)${escapeRe(close)}`,
		"g"
	);
	return { open, close, re };
}

// Module state read by the CodeMirror extensions; set by the plugin.
let syntax: Syntax = makeSyntax(DEFAULT_SETTINGS.open, DEFAULT_SETTINGS.close);
let templatesFolder = DEFAULT_SETTINGS.templatesFolder;

function findPlaceholders(text: string): Placeholder[] {
	const out: Placeholder[] = [];
	const re = new RegExp(syntax.re.source, "g");
	let m: RegExpExecArray | null;
	while ((m = re.exec(text))) {
		const from = m.index;
		const to = from + m[0].length;
		out.push({ from, to, hintFrom: from + syntax.open.length, hintTo: to - syntax.close.length });
	}
	return out;
}

function inTemplatesFolder(path: string | undefined): boolean {
	if (!path || !templatesFolder) return false;
	const f = templatesFolder.replace(/\/+$/, "");
	return path === f || path.startsWith(f + "/");
}

/** Inert = show raw, editable hints: source mode, or a file in the templates folder. */
function isInert(state: EditorState): boolean {
	const livePreview = state.field(editorLivePreviewField, false) ?? true;
	if (!livePreview) return true;
	const file = state.field(editorInfoField, false)?.file;
	return inTemplatesFolder(file?.path);
}

// ───────────────────────── editor extensions ─────────────────────────

const refreshEffect = StateEffect.define<null>();

const placeholderField = StateField.define<Placeholder[]>({
	create: (s) => findPlaceholders(s.doc.toString()),
	update(value, tr) {
		if (tr.docChanged || tr.effects.some((e) => e.is(refreshEffect)))
			return findPlaceholders(tr.state.doc.toString());
		return value;
	},
});

/** Typing (or pasting) into a placeholder replaces the whole placeholder. */
const replaceOnInput = EditorState.transactionFilter.of((tr) => {
	if (!tr.docChanged || !tr.isUserEvent("input")) return tr;
	if (isInert(tr.startState)) return tr;
	const phs = tr.startState.field(placeholderField, false);
	if (!phs || phs.length === 0) return tr;

	const changes: { fromA: number; toA: number; fromB: number; text: string }[] = [];
	tr.changes.iterChanges((fromA, toA, fromB, _toB, inserted) =>
		changes.push({ fromA, toA, fromB, text: inserted.toString() })
	);
	if (changes.length !== 1) return tr; // multi-cursor edits: leave alone
	const c = changes[0];
	if (!c.text) return tr;
	const ph = phs.find((p) => c.fromA >= p.from && c.toA <= p.to);
	if (!ph) return tr;

	// Keep the cursor where the original edit put it, relative to the inserted text
	// (e.g. auto-paired brackets put it in the middle).
	const head = tr.newSelection.main.head;
	const offset = head >= c.fromB && head <= c.fromB + c.text.length ? head - c.fromB : c.text.length;

	return {
		changes: { from: ph.from, to: ph.to, insert: c.text },
		selection: { anchor: ph.from + offset },
		userEvent: tr.annotation(Transaction.userEvent),
		scrollIntoView: true,
	};
});

const hintMark = Decoration.mark({ class: "gw-hint" });
const delimMark = Decoration.mark({ class: "gw-delim" });
const hideDelim = Decoration.replace({});
const atomicMark = Decoration.mark({});

function buildDecorations(view: EditorView): DecorationSet {
	const b = new RangeSetBuilder<Decoration>();
	const inert = isInert(view.state);
	for (const p of view.state.field(placeholderField)) {
		b.add(p.from, p.hintFrom, inert ? delimMark : hideDelim);
		b.add(p.hintFrom, p.hintTo, hintMark);
		b.add(p.hintTo, p.to, inert ? delimMark : hideDelim);
	}
	return b.finish();
}

const placeholderView = ViewPlugin.fromClass(
	class {
		decorations: DecorationSet;
		constructor(view: EditorView) {
			this.decorations = buildDecorations(view);
		}
		update(u: ViewUpdate) {
			const modeChanged =
				u.startState.field(editorLivePreviewField, false) !==
				u.state.field(editorLivePreviewField, false);
			if (
				u.docChanged ||
				modeChanged ||
				u.transactions.some((t) => t.effects.some((e) => e.is(refreshEffect)))
			)
				this.decorations = buildDecorations(u.view);
		}
	},
	{ decorations: (v) => v.decorations }
);

/** The cursor treats a placeholder as one unit: it can sit before or after it, not inside. */
const atomicPlaceholders = EditorView.atomicRanges.of((view) => {
	const b = new RangeSetBuilder<Decoration>();
	if (isInert(view.state)) return b.finish();
	for (const p of view.state.field(placeholderField)) b.add(p.from, p.to, atomicMark);
	return b.finish();
});

// ───────────────────────── in-place glimpse ─────────────────────────

/** Renders template Markdown into a container; set by the plugin while a glimpse is open. */
let renderTemplate: ((md: string, el: HTMLElement) => void) | null = null;

class TemplateSectionWidget extends WidgetType {
	constructor(readonly md: string) {
		super();
	}
	eq(other: TemplateSectionWidget) {
		return other.md === this.md;
	}
	toDOM() {
		const el = document.createElement("div");
		el.className = "gw-inplace markdown-rendered";
		renderTemplate?.(this.md, el);
		return el;
	}
	ignoreEvent() {
		return true;
	}
}

const glimpseEffect = StateEffect.define<DecorationSet | null>();

const glimpseField = StateField.define<DecorationSet>({
	create: () => Decoration.none,
	update(value, tr) {
		for (const e of tr.effects) if (e.is(glimpseEffect)) return e.value ?? Decoration.none;
		return tr.docChanged ? Decoration.none : value;
	},
	provide: (f) => EditorView.decorations.from(f),
});

const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const normHeading = (s: string) => s.trim().toLowerCase();

/** Template body → map of heading → section body ("" key = text before the first heading). */
function templateSections(body: string): Map<string, string> {
	const out = new Map<string, string>();
	let key = "";
	let buf: string[] = [];
	let fence = false;
	const flush = () => {
		if (!out.has(key)) out.set(key, buf.join("\n"));
	};
	for (const line of body.split("\n")) {
		if (/^\s*(```|~~~)/.test(line)) fence = !fence;
		const m = !fence && line.match(HEADING);
		if (m) {
			flush();
			key = normHeading(m[2]);
			buf = [];
		} else buf.push(line);
	}
	flush();
	return out;
}

/** Decorations that hide each note section's body and show the template's in its place. */
function buildInPlaceGlimpse(doc: DocText, tpl: Map<string, string>): DecorationSet {
	// Locate headings (skipping frontmatter and code fences).
	let first = 1;
	if (doc.lines > 1 && doc.line(1).text.trim() === "---") {
		for (let i = 2; i <= doc.lines; i++)
			if (/^(---|\.\.\.)\s*$/.test(doc.line(i).text)) {
				first = i + 1;
				break;
			}
	}
	const heads: { line: number; key: string }[] = [{ line: first - 1, key: "" }];
	let fence = false;
	for (let i = first; i <= doc.lines; i++) {
		const text = doc.line(i).text;
		if (/^\s*(```|~~~)/.test(text)) fence = !fence;
		const m = !fence && text.match(HEADING);
		if (m) heads.push({ line: i, key: normHeading(m[2]) });
	}

	const b = new RangeSetBuilder<Decoration>();
	heads.forEach((h, idx) => {
		const md = tpl.get(h.key);
		if (md === undefined) return; // section not in template: keep the user's text
		const start = h.line + 1;
		const end = (idx + 1 < heads.length ? heads[idx + 1].line : doc.lines + 1) - 1;
		const widget = new TemplateSectionWidget(md.trim());
		if (end >= start) {
			b.add(doc.line(start).from, doc.line(end).to, Decoration.replace({ widget, block: true }));
		} else if (h.line >= 1 && md.trim()) {
			b.add(doc.line(h.line).to, doc.line(h.line).to, Decoration.widget({ widget, block: true, side: 1 }));
		}
	});
	return b.finish();
}

// ───────────────────────── reading view ─────────────────────────

function decorateRendered(el: HTMLElement) {
	const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
	const nodes: Text[] = [];
	while (walker.nextNode()) nodes.push(walker.currentNode as Text);
	for (const node of nodes) {
		if (node.parentElement?.closest("code, pre, .gw-hint")) continue;
		const text = node.nodeValue ?? "";
		const re = new RegExp(syntax.re.source, "g");
		let m: RegExpExecArray | null;
		let last = 0;
		const frag = document.createDocumentFragment();
		while ((m = re.exec(text))) {
			frag.append(text.slice(last, m.index));
			const span = document.createElement("span");
			span.className = "gw-hint";
			span.textContent = m[1];
			frag.append(span);
			last = m.index + m[0].length;
		}
		if (last === 0) continue;
		frag.append(text.slice(last));
		node.replaceWith(frag);
	}
}

// ───────────────────────── plugin ─────────────────────────

export default class GhostWriterPlugin extends Plugin {
	settings: GhostWriterSettings;
	recordingKey = false;
	private holding = false;
	private glimpseEl: HTMLElement | null = null;
	private glimpseHost: HTMLElement | null = null;
	private glimpseComponent: Component | null = null;
	private glimpseCm: EditorView | null = null;

	async onload() {
		await this.loadSettings();
		syntax = makeSyntax(this.settings.open, this.settings.close);
		templatesFolder = this.settings.templatesFolder;
		this.applyStyles();

		this.registerEditorExtension([
			placeholderField,
			replaceOnInput,
			placeholderView,
			atomicPlaceholders,
			glimpseField,
		]);
		this.registerMarkdownPostProcessor((el) => decorateRendered(el));

		this.addCommand({
			id: "link-note-to-template",
			name: "Link note to template (for glimpse)",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!file || file.extension !== "md") return false;
				if (!checking) new TemplatePicker(this, file).open();
				return true;
			},
		});

		// Hold-to-glimpse. Capture phase so the editor never receives the keystroke.
		this.registerDomEvent(
			window,
			"keydown",
			(e: KeyboardEvent) => {
				if (this.recordingKey || !matchesKey(e, this.settings.glimpseKey)) return;
				e.preventDefault();
				e.stopPropagation();
				if (e.repeat || this.holding) return;
				this.holding = true;
				void this.showGlimpse();
			},
			{ capture: true }
		);
		this.registerDomEvent(
			window,
			"keyup",
			(e: KeyboardEvent) => {
				if (!this.holding) return;
				const k = this.settings.glimpseKey;
				// macOS drops keyup for other keys while Cmd is held, so a modifier release also ends it.
				if (
					e.code === k.code ||
					(k.ctrl && e.key === "Control") ||
					(k.alt && e.key === "Alt") ||
					(k.shift && e.key === "Shift") ||
					(k.meta && e.key === "Meta")
				)
					this.hideGlimpse();
			},
			{ capture: true }
		);
		this.registerDomEvent(window, "blur", () => this.hideGlimpse());

		this.addSettingTab(new GhostWriterSettingTab(this.app, this));
	}

	onunload() {
		this.hideGlimpse();
		for (const v of STYLE_VARS) document.body.style.removeProperty(v);
	}

	/** Ghost-text look is driven by CSS variables on <body>; styles.css reads them. */
	applyStyles() {
		const s = this.settings;
		const b = document.body.style;
		b.setProperty("--gw-color", s.color || "var(--text-faint)");
		b.setProperty("--gw-opacity", String(s.opacity));
		b.setProperty("--gw-style", s.italic ? "italic" : "normal");
		b.setProperty("--gw-weight", s.bold ? "var(--bold-weight, 600)" : "inherit");
		b.setProperty("--gw-decoration", s.underline === "none" ? "none" : `underline ${s.underline}`);
	}

	async loadSettings() {
		const data = (await this.loadData()) ?? {};
		this.settings = Object.assign({}, DEFAULT_SETTINGS, data);
		this.settings.glimpseKey = Object.assign({}, DEFAULT_SETTINGS.glimpseKey, data.glimpseKey);
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	/** Re-read syntax/folder settings and redraw every open note. */
	applySettings() {
		syntax = makeSyntax(this.settings.open, this.settings.close);
		templatesFolder = this.settings.templatesFolder;
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (!(leaf.view instanceof MarkdownView)) return;
			const cm = (leaf.view.editor as unknown as { cm?: EditorView }).cm;
			cm?.dispatch({ effects: refreshEffect.of(null) });
			leaf.view.previewMode?.rerender(true);
		});
	}

	resolveTemplate(file: TFile): TFile | null {
		const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
		let v: unknown = fm?.[this.settings.templateProperty];
		if (Array.isArray(v)) v = v[0];
		if (typeof v === "string" && v.trim()) {
			const linkpath = v.trim().replace(/^\[\[/, "").replace(/\]\]$/, "").split("|")[0].split("#")[0];
			const linked = this.app.metadataCache.getFirstLinkpathDest(linkpath, file.path);
			if (linked) return linked;
		}
		return this.matchTemplateByHeadings(file);
	}

	/**
	 * No template property: pick the template (in the templates folder) whose headings
	 * the note shares most. Needs at least half of the template's headings present.
	 */
	private matchTemplateByHeadings(file: TFile): TFile | null {
		const norm = (s: string) => s.trim().toLowerCase();
		const noteHeads = new Set(
			(this.app.metadataCache.getFileCache(file)?.headings ?? []).map((h) => norm(h.heading))
		);
		if (!noteHeads.size) return null;
		let best: TFile | null = null;
		let bestScore = 0;
		for (const f of this.app.vault.getMarkdownFiles()) {
			if (f === file || !inTemplatesFolder(f.path)) continue;
			const heads = this.app.metadataCache.getFileCache(f)?.headings ?? [];
			if (!heads.length) continue;
			const score = heads.filter((h) => noteHeads.has(norm(h.heading))).length / heads.length;
			if (score > bestScore) {
				bestScore = score;
				best = f;
			}
		}
		return bestScore >= 0.5 ? best : null;
	}

	private async showGlimpse() {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		const file = view?.file;
		if (!view || !file) return;
		const tpl = this.resolveTemplate(file);
		if (!tpl) {
			new Notice(
				`No template found: none in "${this.settings.templatesFolder}" shares this note's headings. Add a "${this.settings.templateProperty}" property, or run "Link note to template".`
			);
			return;
		}

		const raw = await this.app.vault.cachedRead(tpl);
		if (!this.holding) return;
		const body = raw
			.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "") // frontmatter
			.replace(/<%[\s\S]*?%>/g, ""); // Templater tags

		// Editing mode: swap each section's body for the template's, in place.
		const cm = view.getMode() === "source" ? (view.editor as unknown as { cm?: EditorView }).cm : undefined;
		if (cm) {
			this.glimpseComponent = new Component();
			this.glimpseComponent.load();
			renderTemplate = (md, el) => this.renderGhostMarkdown(md, el, tpl.path);
			this.glimpseCm = cm;
			cm.dispatch({ effects: glimpseEffect.of(buildInPlaceGlimpse(cm.state.doc, templateSections(body))) });
			return;
		}

		// Reading view: overlay the whole template.
		// Remember the note's scroll position as a fraction.
		const scroller = view.contentEl.querySelector<HTMLElement>(
			view.getMode() === "preview" ? ".markdown-preview-view" : ".cm-scroller"
		);
		const ratio =
			scroller && scroller.scrollHeight > scroller.clientHeight
				? scroller.scrollTop / (scroller.scrollHeight - scroller.clientHeight)
				: 0;

		const host = view.contentEl;
		host.addClass("gw-glimpse-host");
		const overlay = host.createDiv({ cls: "gw-glimpse" });
		overlay.createDiv({ cls: "gw-glimpse-label", text: `Template: ${tpl.basename}` });
		const readable = (this.app.vault as unknown as { getConfig?: (k: string) => unknown }).getConfig?.(
			"readableLineLength"
		);
		const preview = overlay.createDiv({
			cls: ["markdown-preview-view", "markdown-rendered", readable ? "is-readable-line-width" : ""].filter(Boolean),
		});
		const sizer = preview.createDiv({ cls: "markdown-preview-sizer markdown-preview-section" });

		this.glimpseEl = overlay;
		this.glimpseHost = host;
		this.glimpseComponent = new Component();
		this.glimpseComponent.load();
		await this.renderGhostMarkdown(body, sizer, tpl.path);
		if (!this.holding) return this.hideGlimpse();
		overlay.scrollTop = ratio * (overlay.scrollHeight - overlay.clientHeight);
	}

	/**
	 * Render template Markdown, showing ghost text as styled blocks. With a comment-style
	 * syntax (%%? … %%) Obsidian's renderer would strip it, so hints are rendered separately.
	 */
	private async renderGhostMarkdown(md: string, el: HTMLElement, sourcePath: string) {
		const comp = this.glimpseComponent;
		if (!comp) return;
		const re = new RegExp(syntax.re.source, "g");
		const segments: { ghost: boolean; text: string }[] = [];
		let last = 0;
		let m: RegExpExecArray | null;
		while ((m = re.exec(md))) {
			segments.push({ ghost: false, text: md.slice(last, m.index) });
			segments.push({ ghost: true, text: m[1].trim() });
			last = m.index + m[0].length;
		}
		segments.push({ ghost: false, text: md.slice(last) });
		for (const seg of segments) {
			if (!seg.text.trim()) continue;
			const part = el.createDiv({ cls: seg.ghost ? "gw-hint gw-hint-block" : "gw-glimpse-segment" });
			await MarkdownRenderer.render(this.app, seg.text, part, sourcePath, comp);
		}
	}

	private hideGlimpse() {
		this.holding = false;
		if (this.glimpseCm) {
			this.glimpseCm.dispatch({ effects: glimpseEffect.of(null) });
			this.glimpseCm = null;
		}
		renderTemplate = null;
		this.glimpseEl?.remove();
		this.glimpseHost?.removeClass("gw-glimpse-host");
		this.glimpseComponent?.unload();
		this.glimpseEl = this.glimpseHost = null;
		this.glimpseComponent = null;
	}
}

const STYLE_VARS = ["--gw-color", "--gw-opacity", "--gw-style", "--gw-weight", "--gw-decoration"];

function matchesKey(e: KeyboardEvent, k: HoldKey): boolean {
	return (
		e.code === k.code &&
		e.ctrlKey === k.ctrl &&
		e.altKey === k.alt &&
		e.shiftKey === k.shift &&
		e.metaKey === k.meta
	);
}

function describeKey(k: HoldKey): string {
	const mac = navigator.platform.toLowerCase().includes("mac");
	const parts: string[] = [];
	if (k.ctrl) parts.push("Ctrl");
	if (k.alt) parts.push(mac ? "Option" : "Alt");
	if (k.shift) parts.push("Shift");
	if (k.meta) parts.push(mac ? "Cmd" : "Win");
	parts.push(k.code.replace(/^Key/, "").replace(/^Digit/, ""));
	return parts.join(" + ");
}

// ───────────────────────── modals ─────────────────────────

class TemplatePicker extends FuzzySuggestModal<TFile> {
	constructor(private plugin: GhostWriterPlugin, private target: TFile) {
		super(plugin.app);
		this.setPlaceholder("Pick the template this note was made from");
	}
	getItems(): TFile[] {
		const files = this.app.vault.getMarkdownFiles();
		const inFolder = files.filter((f) => inTemplatesFolder(f.path));
		return inFolder.length ? inFolder : files;
	}
	getItemText(f: TFile): string {
		return f.path;
	}
	async onChooseItem(tpl: TFile) {
		const link = this.app.metadataCache.fileToLinktext(tpl, this.target.path, true);
		await this.app.fileManager.processFrontMatter(this.target, (fm) => {
			fm[this.plugin.settings.templateProperty] = `[[${link}]]`;
		});
		new Notice(`Linked to ${tpl.basename}`);
	}
}

class SyntaxChangeModal extends Modal {
	constructor(
		private plugin: GhostWriterPlugin,
		private newOpen: string,
		private newClose: string
	) {
		super(plugin.app);
	}

	async onOpen() {
		const { contentEl } = this;
		const { open: oldOpen, close: oldClose } = this.plugin.settings;
		this.titleEl.setText("Change ghost text syntax");
		contentEl.createEl("p", {
			text: `${oldOpen}…${oldClose}  →  ${this.newOpen}…${this.newClose}`,
		});
		const status = contentEl.createEl("p", { text: "Scanning vault…" });

		const oldRe = makeSyntax(oldOpen, oldClose).re;
		const hits: TFile[] = [];
		let count = 0;
		for (const f of this.app.vault.getMarkdownFiles()) {
			const n = (await this.app.vault.cachedRead(f)).match(new RegExp(oldRe.source, "g"))?.length ?? 0;
			if (n) {
				hits.push(f);
				count += n;
			}
		}

		if (!hits.length) {
			status.setText("No placeholders in the old syntax were found.");
		} else {
			status.setText(
				`Found ${count} placeholder${count === 1 ? "" : "s"} in ${hits.length} note${hits.length === 1 ? "" : "s"} written in the old syntax. ` +
					`Rewriting edits those files and cannot be undone. If you don't rewrite them, they will show as plain text.`
			);
		}

		new Setting(contentEl)
			.addButton((b) =>
				b
					.setButtonText(hits.length ? `Rewrite ${hits.length} note${hits.length === 1 ? "" : "s"}` : "Apply")
					.setCta()
					.onClick(async () => {
						b.setDisabled(true);
						for (const f of hits) {
							await this.app.vault.process(f, (d) =>
								d.replace(new RegExp(oldRe.source, "g"), (_m, hint: string) => this.newOpen + hint + this.newClose)
							);
						}
						await this.commit();
						if (hits.length) new Notice(`Rewrote placeholders in ${hits.length} notes.`);
					})
			)
			.addButton((b) =>
				b
					.setButtonText("Change syntax only")
					.setDisabled(!hits.length)
					.onClick(() => this.commit())
			)
			.addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()));
	}

	private async commit() {
		this.plugin.settings.open = this.newOpen;
		this.plugin.settings.close = this.newClose;
		await this.plugin.saveSettings();
		this.plugin.applySettings();
		this.close();
	}

	onClose() {
		this.contentEl.empty();
	}
}

// ───────────────────────── settings tab ─────────────────────────

class GhostWriterSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: GhostWriterPlugin) {
		super(app, plugin);
	}

	display() {
		const { containerEl } = this;
		containerEl.empty();
		const s = this.plugin.settings;
		let pendingOpen = s.open;
		let pendingClose = s.close;

		new Setting(containerEl).setName("Syntax").setHeading();
		new Setting(containerEl)
			.setName("Opening marker")
			.addText((t) => t.setValue(s.open).onChange((v) => (pendingOpen = v)));
		new Setting(containerEl)
			.setName("Closing marker")
			.addText((t) => t.setValue(s.close).onChange((v) => (pendingClose = v)));
		new Setting(containerEl)
			.setDesc("Changing the syntax asks whether to rewrite existing ghost text across the vault.")
			.addButton((b) =>
				b.setButtonText("Apply syntax").onClick(() => {
					if (!pendingOpen || !pendingClose) return new Notice("Both markers must be non-empty.");
					if (pendingOpen === s.open && pendingClose === s.close) return new Notice("Syntax unchanged.");
					new SyntaxChangeModal(this.plugin, pendingOpen, pendingClose).open();
				})
			);

		new Setting(containerEl).setName("Appearance").setHeading();
		const preview = containerEl.createDiv({ cls: "gw-settings-preview" });
		preview.createSpan({ text: "Preview: " });
		preview.createSpan({ cls: "gw-hint", text: "State the core claim in two sentences." });
		const save = async () => {
			await this.plugin.saveSettings();
			this.plugin.applyStyles();
		};
		new Setting(containerEl)
			.setName("Colour")
			.setDesc(s.color ? "Custom colour." : "Using the theme's faint text colour.")
			.addColorPicker((c) =>
				c.setValue(s.color || "#999999").onChange(async (v) => {
					s.color = v;
					await save();
				})
			)
			.addExtraButton((b) =>
				b
					.setIcon("rotate-ccw")
					.setTooltip("Use theme colour")
					.onClick(async () => {
						s.color = "";
						await save();
						this.display();
					})
			);
		new Setting(containerEl).setName("Opacity").addSlider((sl) =>
			sl
				.setLimits(0.2, 1, 0.05)
				.setValue(s.opacity)
				.setDynamicTooltip()
				.onChange(async (v) => {
					s.opacity = v;
					await save();
				})
		);
		new Setting(containerEl).setName("Italic").addToggle((t) =>
			t.setValue(s.italic).onChange(async (v) => {
				s.italic = v;
				await save();
			})
		);
		new Setting(containerEl).setName("Bold").addToggle((t) =>
			t.setValue(s.bold).onChange(async (v) => {
				s.bold = v;
				await save();
			})
		);
		new Setting(containerEl).setName("Underline").addDropdown((d) =>
			d
				.addOptions({ none: "None", dotted: "Dotted", dashed: "Dashed", solid: "Solid" })
				.setValue(s.underline)
				.onChange(async (v) => {
					s.underline = v as GhostWriterSettings["underline"];
					await save();
				})
		);

		new Setting(containerEl).setName("Templates").setHeading();
		new Setting(containerEl)
			.setName("Templates folder")
			.setDesc("Hints in this folder stay editable as plain text. Also the list shown by “Link note to template”.")
			.addText((t) =>
				t.setValue(s.templatesFolder).onChange(async (v) => {
					s.templatesFolder = v.trim();
					await this.plugin.saveSettings();
					this.plugin.applySettings();
				})
			);
		new Setting(containerEl)
			.setName("Template property")
			.setDesc("Frontmatter property linking a note to its template, e.g. template: \"[[literature-note]]\".")
			.addText((t) =>
				t.setValue(s.templateProperty).onChange(async (v) => {
					s.templateProperty = v.trim() || DEFAULT_SETTINGS.templateProperty;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl).setName("Glimpse").setHeading();
		const keySetting = new Setting(containerEl)
			.setName("Hold key")
			.setDesc(`Hold to see the note's template. Current: ${describeKey(s.glimpseKey)}`);
		keySetting.addButton((b) =>
			b.setButtonText("Record").onClick(() => {
				b.setButtonText("Press keys…");
				this.plugin.recordingKey = true;
				const handler = (e: KeyboardEvent) => {
					if (["Control", "Alt", "Shift", "Meta"].includes(e.key)) return; // wait for the main key
					e.preventDefault();
					e.stopPropagation();
					window.removeEventListener("keydown", handler, true);
					this.plugin.recordingKey = false;
					s.glimpseKey = { code: e.code, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey };
					void this.plugin.saveSettings();
					this.display();
				};
				window.addEventListener("keydown", handler, true);
			})
		);
	}

	hide() {
		this.plugin.recordingKey = false;
	}
}

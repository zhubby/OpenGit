/**
 * [INPUT]: 议题原始 Markdown、只读状态与用户的选区和操作。
 * [OUTPUT]: 可视化编辑和 Markdown 源码切换，仅在正文变更时同步草稿。
 * [POS]: 仅编辑时加载 Tiptap，新建和详情编辑共享，存储沿用 Issue.body。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import { Markdown } from "@tiptap/markdown";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import {
  Bold, Check, Code, FileCode2, Heading1, Heading2, Heading3, ImagePlus, Italic, Link2,
  List, ListChecks, ListOrdered, Minus, Quote, Redo2, RemoveFormatting, SquareCode, Strikethrough,
  Table2, Undo2, Unlink, X, type LucideIcon,
} from "lucide-react";
import { descriptionUrl } from "@/lib/issues/description";
import styles from "./issue-description.module.css";

const extensions = [
  StarterKit.configure({
    underline: false,
    link: { openOnClick: false, defaultProtocol: "https", isAllowedUri: url => !!descriptionUrl(url) },
  }),
  TaskList, TaskItem.configure({ nested: true }), TableKit,
  Image.extend({
    renderHTML({ HTMLAttributes: { src, alt, title } }) {
      const url = typeof src === "string" && descriptionUrl(src, true);
      return url ? ["img", { src: url, alt, title, referrerpolicy: "no-referrer" }] : ["span", alt || ""];
    },
  }).configure({ inline: true }),
  Markdown,
];

type Props = { value: string; disabled: boolean; onChange: (value: string) => void };

export default function IssueEditor({ value, onChange, disabled }: Props) {
  const t = useTranslations("issues");
  const [source, setSource] = useState(false);
  const [parseFailed, setParseFailed] = useState(false);
  const lastValue = useRef("");
  const editor = useEditor({
    immediatelyRender: false, extensions,
    editorProps: {
      attributes: {
        class: styles.content + " " + styles.editable,
        role: "textbox", "aria-multiline": "true", "aria-label": t("description"),
      },
    },
    onUpdate: ({ editor }) => {
      lastValue.current = editor.getMarkdown();
      onChange(lastValue.current);
    },
  });

  useEffect(() => { editor?.setEditable(!disabled, false); }, [editor, disabled]);
  useEffect(() => {
    if (!editor || source || lastValue.current === value) return;
    try {
      editor.chain().setMeta("addToHistory", false).setContent(value, { contentType: "markdown", emitUpdate: false }).run();
      lastValue.current = value;
    } catch {
      setParseFailed(true);
      setSource(true);
    }
  }, [editor, source, value]);

  return <div className="min-w-0">
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-sm">
      <span>{t("description")}</span>
      <div className="flex border border-border bg-background text-xs" role="group" aria-label={t("editor_mode")}>
        {[false, true].map(mode => <button key={String(mode)} type="button" aria-pressed={mode === source}
          disabled={disabled} onClick={() => { setParseFailed(false); setSource(mode); }}
          className="flex h-7 items-center gap-1.5 px-2 text-muted-foreground hover:text-foreground aria-pressed:bg-muted aria-pressed:text-primary">
          {mode && <FileCode2 size={14} aria-hidden />}{t(mode ? "editor_markdown" : "editor_rich")}
        </button>)}
      </div>
    </div>
    <div className="border border-border bg-background focus-within:border-primary">
      {source ? <textarea aria-label={t("description")} value={value} disabled={disabled}
        onChange={event => onChange(event.target.value)} spellCheck={false}
        className="block min-h-80 w-full resize-y bg-transparent p-4 font-mono text-sm leading-6 focus:outline-none" /> :
        <>
          {editor && <Toolbar editor={editor} disabled={disabled} />}
          <EditorContent editor={editor} className="min-h-72" />
        </>}
    </div>
    {parseFailed && <p role="alert" className="mt-2 text-xs text-destructive">{t("editor_parse_failed")}</p>}
  </div>;
}

function Toolbar({ editor, disabled }: { editor: Editor; disabled: boolean }) {
  const t = useTranslations("issues");
  const [address, setAddress] = useState<{ image: boolean; text: string }>();
  const active = useEditorState({ editor, selector: ({ editor }) => ({
    h1: editor.isActive("heading", { level: 1 }), h2: editor.isActive("heading", { level: 2 }),
    h3: editor.isActive("heading", { level: 3 }), bold: editor.isActive("bold"), italic: editor.isActive("italic"),
    strike: editor.isActive("strike"), quote: editor.isActive("blockquote"), code: editor.isActive("code"),
    block: editor.isActive("codeBlock"), bullets: editor.isActive("bulletList"), numbers: editor.isActive("orderedList"),
    tasks: editor.isActive("taskList"), link: editor.isActive("link"), table: editor.isActive("table"),
    undo: editor.can().undo(), redo: editor.can().redo(),
  }) });
  const chain = () => editor.chain().focus();
  const url = address && descriptionUrl(address.text.trim(), address.image);
  function apply() {
    if (!address || !url) return;
    if (address.image) chain().setImage({ src: url, alt: editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to) }).run();
    else if (editor.state.selection.empty && !active.link) {
      chain().insertContent({ type: "text", text: url, marks: [{ type: "link", attrs: { href: url } }] }).run();
    } else chain().extendMarkRange("link").setLink({ href: url }).run();
    setAddress(undefined);
  }
  function tool(name: string, Icon: LucideIcon, run: () => void, pressed?: boolean, unavailable = false) {
    const label = t("editor_" + name);
    return <button type="button" aria-label={label} title={label} aria-pressed={pressed} disabled={unavailable}
      onMouseDown={event => event.preventDefault()} onClick={run}
      className="grid size-8 place-items-center text-muted-foreground hover:bg-muted hover:text-foreground aria-pressed:bg-primary/15 aria-pressed:text-primary disabled:opacity-35">
      <Icon size={16} aria-hidden />
    </button>;
  }
  return <fieldset disabled={disabled} className="min-w-0 border-b border-border bg-card">
    <div className="flex flex-wrap items-center gap-y-1 p-1.5" role="group" aria-label={t("editor_format")}>
      {tool("h1", Heading1, () => chain().toggleHeading({ level: 1 }).run(), active.h1)}
      {tool("h2", Heading2, () => chain().toggleHeading({ level: 2 }).run(), active.h2)}
      {tool("h3", Heading3, () => chain().toggleHeading({ level: 3 }).run(), active.h3)}
      <span aria-hidden className="mx-1 h-4 border-l border-border" />
      {tool("bold", Bold, () => chain().toggleBold().run(), active.bold)}
      {tool("italic", Italic, () => chain().toggleItalic().run(), active.italic)}
      {tool("strike", Strikethrough, () => chain().toggleStrike().run(), active.strike)}
      {tool("quote", Quote, () => chain().toggleBlockquote().run(), active.quote)}
      {tool("code", Code, () => chain().toggleCode().run(), active.code)}
      {tool("block", SquareCode, () => chain().toggleCodeBlock().run(), active.block)}
      <span aria-hidden className="mx-1 h-4 border-l border-border" />
      {tool("bullets", List, () => chain().toggleBulletList().run(), active.bullets)}
      {tool("numbers", ListOrdered, () => chain().toggleOrderedList().run(), active.numbers)}
      {tool("tasks", ListChecks, () => chain().toggleTaskList().run(), active.tasks)}
      {tool("link", Link2, () => setAddress({ image: false, text: editor.getAttributes("link").href ?? "" }), active.link)}
      {active.link && tool("unlink", Unlink, () => chain().extendMarkRange("link").unsetLink().run())}
      {tool("image", ImagePlus, () => setAddress({ image: true, text: "" }))}
      {tool("table", Table2, () => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(), active.table, active.table)}
      {tool("divider", Minus, () => chain().setHorizontalRule().run())}
      <span aria-hidden className="mx-1 h-4 border-l border-border" />
      {tool("clear", RemoveFormatting, () => chain().unsetAllMarks().clearNodes().run())}
      {tool("undo", Undo2, () => chain().undo().run(), undefined, !active.undo)}
      {tool("redo", Redo2, () => chain().redo().run(), undefined, !active.redo)}
    </div>
    {active.table && <div className="flex flex-wrap gap-2 border-t border-border p-2 text-xs text-primary">
      {(["addRowAfter", "addColumnAfter", "deleteRow", "deleteColumn", "deleteTable"] as const).map(command =>
        <button key={command} type="button" className="p-1 hover:underline" onClick={() => chain()[command]().run()}>{t("editor_" + command)}</button>)}
    </div>}
    {address && <div className="flex items-center gap-1 border-t border-border p-2 text-sm">
      <input autoFocus key={String(address.image)} aria-label={t(address.image ? "editor_image_url" : "editor_link_url")}
        className="min-w-0 flex-1 border border-border bg-background px-2 py-1.5" placeholder={t(address.image ? "editor_image_url" : "editor_link_url")}
        value={address.text} onChange={event => setAddress({ ...address, text: event.target.value })}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") { event.preventDefault(); apply(); }
          if (event.key === "Escape") { event.preventDefault(); setAddress(undefined); editor.commands.focus(); }
        }} />
      {tool("apply", Check, apply, undefined, !url)}
      {tool("cancel", X, () => { setAddress(undefined); editor.commands.focus(); })}
    </div>}
  </fieldset>;
}

/**
 * [INPUT]: 主题与首批回复、仓库权限和当前登录名。
 * [OUTPUT]: 双语讨论详情、开关主题、行内回复与编辑、删除确认、答复引用及续页。
 * [POS]: 讨论详情。回复写入同时推进主题版本，主题和回复分别携带自己的版本条件。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { ArrowLeft, CheckCheck, CircleCheck, MessageCircle, MessagesSquare, Pencil, Reply as ReplyIcon, Send, Trash2, X } from "lucide-react";
import { Avatar } from "@/components/account/avatar";
import { RelativeTime } from "@/components/localized-data";
import { Button } from "@/components/ui/button";
import { notify } from "@/components/ui/notify";
import { RequestFailure } from "@/components/ui/request-failure";
import { readResource } from "@/lib/api/recovery";
import { browserWrite } from "@/lib/api/browser-write";
import { forumBatch, forumLimit, type Access, type Reply, type Topic } from "@/lib/knowledge";
import { repositoryPath } from "@/lib/resource-routes";
import { Category, TopicEditor, TopicState } from "./forum-parts";
import { Confirm, More, ReadOnly, useOperation } from "./shared";

function Byline({ entry }: { entry: Reply | Topic }) {
  const t = useTranslations("knowledge");
  return <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">
    <Avatar name={entry.author} /><span className="font-semibold text-foreground">{entry.author}</span>
    <RelativeTime value={entry.created} />
    {"replyTo" in entry && entry.version !== "1" && <span>{t("edited")}</span>}
  </div>;
}

export function ForumTopicPage({ repo, access, initialTopic, initialReplies }: {
  repo: string; access: Access; initialTopic: Topic; initialReplies: Reply[];
}) {
  const t = useTranslations("knowledge");
  const router = useRouter();
  const [topic, setTopic] = useState(initialTopic);
  const [batch, setBatch] = useState(() => forumBatch(initialReplies));
  const [action, setAction] = useState<"topic" | "edit" | "delete">();
  const [selected, setSelected] = useState<Reply>();
  const [edited, setEdited] = useState("");
  const [draft, setDraft] = useState("");
  const [parent, setParent] = useState<Reply>();
  const composer = useRef<HTMLTextAreaElement>(null);
  const read = useOperation();
  const write = useOperation();
  const api = "/api/repos/" + repo + "/forum/" + topic.id;
  const writable = !access.archived && !access.demo;
  const canManage = writable && (access.login === topic.author || access.role >= 2);
  const canReply = writable && !topic.closed;
  const toggle = useOperation();
  const busy = read.pending || write.pending || toggle.pending;
  const replies = batch.rows;
  const byId = new Map(replies.map(reply => [reply.id, reply]));
  const referenced = new Set(replies.map(reply => reply.replyTo));

  function cancel() {
    setAction(undefined);
    setSelected(undefined);
    write.clear();
  }

  function updateTopic(fields: { title: string; body: string } | { closed: boolean }) {
    const operation = "closed" in fields ? toggle : write;
    operation.run(async () => {
      const result = await browserWrite<{ topic: Topic }>(api, "PATCH", { version: topic.version, ...fields });
      setTopic(result.topic);
      cancel();
      router.refresh();
      notify.success(t("topicSaved"));
    });
  }

  function changeReply(method: "POST" | "PATCH" | "DELETE", reply?: Reply) {
    write.run(async () => {
      const url = api + "/replies" + (reply ? "/" + reply.id : "");
      const data = reply ? { version: reply.version, ...(method === "PATCH" ? { body: edited } : {}) }
        : { body: draft, replyTo: parent?.id ?? "0" };
      const result = await browserWrite<{ reply: Reply }>(url, method, data);
      setBatch(current => ({ ...current, rows: !reply ? [...current.rows, result.reply]
        : method === "DELETE" ? current.rows.filter(row => row.id !== reply.id)
        : current.rows.map(row => row.id === reply.id ? result.reply : row) }));
      // Core 的 reply_event 在同一事务中将主题版本加一，不能接纳并发写入者未读的版本。
      setTopic(current => ({ ...current, version: String(BigInt(current.version) + BigInt(1)) }));
      if (!reply) { setDraft(""); setParent(undefined); }
      else if (parent?.id === reply.id) setParent(method === "DELETE" ? undefined : result.reply);
      cancel();
      router.refresh();
      notify.success(t(method === "DELETE" ? "replyDeleted" : method === "POST" ? "replyPosted" : "replySaved"));
    });
  }

  function more() {
    read.run(async () => {
      const result = await readResource<{ replies: Reply[] }>(api + "/replies?after=" + batch.next + "&limit=" + (forumLimit + 1));
      const next = forumBatch(result.replies);
      // 尚未读完历史时也能回复。续页与本地新发的回复按事件 ID 合并。
      const merged = new Map([...replies, ...next.rows].map(reply => [reply.id, reply]));
      setBatch({ next: next.next, rows: [...merged.values()].sort((a, b) => BigInt(a.id) < BigInt(b.id) ? -1 : 1) });
    });
  }

  return <div className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <Link prefetch={false} className="inline-flex items-center gap-2 text-sm text-primary hover:underline" href={repositoryPath(repo) + "/forum"}>
        <ArrowLeft size={16} aria-hidden />{t("allTopics")}
      </Link>
      {!writable && <ReadOnly access={access} />}
      {canManage && !action && <div className="flex flex-wrap gap-2">
        {!topic.closed && <Button size="sm" variant="outline" disabled={busy} onClick={() => { write.clear(); setAction("topic"); }}>
          <Pencil aria-hidden />{t("editTopic")}
        </Button>}
        <Button size="sm" variant="outline" disabled={busy || toggle.disabled} onClick={() => {
          updateTopic({ closed: !topic.closed });
        }}>{topic.closed ? <MessageCircle aria-hidden /> : <CircleCheck aria-hidden />}{t(topic.closed ? "reopen" : "close")}</Button>
      </div>}
    </div>
    {toggle.failure && <RequestFailure failure={toggle.failure} />}
    {action === "topic" ? <TopicEditor topic={topic} operation={write} onCancel={cancel}
      onSubmit={({ title, body }) => updateTopic({ title, body })} /> :
      <article className="panel">
        <header className="space-y-3 border-b border-border p-4 sm:p-5">
          <div className="flex flex-wrap items-center gap-3">
            <TopicState topic={topic} /><Category name={topic.category} />
            <span className="font-mono text-xs text-muted-foreground">#{topic.id}</span>
          </div>
          <h1 className="text-2xl font-semibold sm:text-3xl">{topic.title}</h1>
          <Byline entry={topic} />
        </header>
        <p className="whitespace-pre-wrap p-4 text-sm leading-7 sm:p-5">{topic.body}</p>
      </article>}

    <section className="panel" aria-label={t("replies")} aria-busy={read.pending}>
      <div className="panel-heading">
        <h2 className="section-label flex items-center gap-2">
          <MessagesSquare aria-hidden />{t("replies")}
          <span className="font-mono text-[var(--amber)]">{replies.length}{batch.next !== "0" && "+"}</span>
        </h2>
      </div>
      {!replies.length && batch.next === "0" && <p className="p-5 text-sm text-muted-foreground">{t("noReplies")}</p>}
      <div className="divide-y divide-border">
        {replies.map(reply => {
          const accepted = topic.answer === reply.id;
          const own = access.login === reply.author;
          const editing = action === "edit" && selected?.id === reply.id;
          const target = byId.get(reply.replyTo);
          const canDelete = !accepted && (own || access.role >= 2) && !referenced.has(reply.id);
          return <article key={reply.id} id={"reply-" + reply.id} className="scroll-mt-20 space-y-3 p-4 target:bg-muted sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Byline entry={reply} />
              {accepted && <span className="flex items-center gap-1.5 text-xs text-[var(--amber)]"><CheckCheck size={16} aria-hidden />{t("answer")}</span>}
            </div>
            <div className="space-y-3 sm:ml-10">
              {target && <a href={"#reply-" + target.id} className="block truncate border-l-2 border-border pl-3 text-xs leading-5 text-muted-foreground hover:text-primary">
                {t("replyingTo", { author: target.author })} · {target.body}
              </a>}
              {editing ? <form aria-label={t("editReply")} className="space-y-3" onSubmit={event => {
                event.preventDefault();
                changeReply("PATCH", reply);
              }}>
                <textarea autoFocus required value={edited} onChange={event => setEdited(event.target.value)}
                  className="og-input" rows={4} disabled={write.pending} aria-label={t("replyBody")} />
                {write.failure && <RequestFailure failure={write.failure} />}
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" type="submit" disabled={write.disabled || !edited.trim() || edited === reply.body}>{t("save")}</Button>
                  <Button size="sm" variant="outline" disabled={write.pending} onClick={cancel}>{t("cancel")}</Button>
                </div>
              </form> : <p className="whitespace-pre-wrap text-sm leading-6">{reply.body}</p>}
              {canReply && !action && <div className="flex flex-wrap gap-1">
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setParent(reply); composer.current?.focus(); }}>
                  <ReplyIcon aria-hidden />{t("reply")}
                </Button>
                {own && !accepted && <Button size="sm" variant="ghost" disabled={busy} onClick={() => {
                  write.clear(); setSelected(reply); setEdited(reply.body); setAction("edit");
                }}><Pencil aria-hidden />{t("edit")}</Button>}
                {canDelete && <Button size="sm" variant="ghost" className="hover:text-destructive" disabled={busy}
                  onClick={() => { write.clear(); setSelected(reply); setAction("delete"); }}>
                  <Trash2 aria-hidden />{t("delete")}
                </Button>}
              </div>}
            </div>
          </article>;
        })}
      </div>
      {read.failure && <RequestFailure failure={read.failure} />}
      {batch.next !== "0" && <More disabled={read.disabled || write.pending} onClick={more} />}
    </section>

    {topic.closed && <p className="flex items-center gap-2 text-sm text-muted-foreground">
      <CircleCheck size={16} aria-hidden />{t("closedHint")}
    </p>}
    {canReply && !action && <form className="panel space-y-3 p-4 sm:p-5" aria-label={t("writeReply")}
      onSubmit={event => { event.preventDefault(); changeReply("POST"); }}>
      <label htmlFor="new-reply" className="block text-sm font-semibold">{t("writeReply")}</label>
      {parent && <div className="flex items-center justify-between gap-2 border-l-2 border-primary bg-muted pl-3 text-xs">
        <span className="truncate">{t("replyingTo", { author: parent.author })} · {parent.body}</span>
        <Button variant="ghost" size="sm" aria-label={t("cancelReply")} onClick={() => setParent(undefined)}><X aria-hidden /></Button>
      </div>}
      <textarea ref={composer} id="new-reply" required rows={4} className="og-input" value={draft} disabled={write.pending}
        onChange={event => setDraft(event.target.value)} placeholder={t("replyHint")} />
      {write.failure && <RequestFailure failure={write.failure} />}
      <div className="flex justify-end">
        <Button type="submit" disabled={busy || write.disabled || !draft.trim()}><Send aria-hidden />{t("postReply")}</Button>
      </div>
    </form>}
    {action === "delete" && selected && <Confirm title={t("deleteReply")} detail={t("deleteReplyDetail")} destructive
      onCancel={cancel} action={() => changeReply("DELETE", selected)} operation={write} />}
  </div>;
}

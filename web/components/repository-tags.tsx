/**
 * [INPUT]: 仓库路径、管理权限、同源 Git 标签 API 或只读演示数据。
 * [OUTPUT]: 仓库 Git 标签列表，向有权限的用户提供创建、移动、确认删除和目标变化时的显式比较。
 * [POS]: 独立仓库标签页，写入权限与引用并发校验由服务端负责。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { RefreshCw, Tag as TagIcon, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { RequestFailure } from "./ui/request-failure";
import { browserWrite, readFailure, asFailure, type WriteFailure } from "@/lib/api/browser-write";
import { Button } from "@/components/ui/button";

type RepositoryTag = { name: string; ref: string; target: string };

async function listTags(path: string, signal?: AbortSignal): Promise<RepositoryTag[]> {
  const response = await fetch(path, { cache: "no-store", signal });
  if (!response.ok) throw await readFailure(response);
  const data = (await response.json()).data;
  if (!Array.isArray(data?.tags)) throw new Error();
  return data.tags;
}

type Props = { repo: string; canManage: boolean; fixtureTags?: RepositoryTag[] };

export function RepositoryTags({ repo, canManage, fixtureTags }: Props) {
  const t = useTranslations("repository");
  const path = `/api/repos/${repo}/tags`;
  const [tags, setTags] = useState(fixtureTags);
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [editing, setEditing] = useState<string>();
  const [pending, setPending] = useState(fixtureTags === undefined);
  const [error, setError] = useState<WriteFailure>();
  const [expected, setExpected] = useState("");
  const [reviewRequired, setReviewRequired] = useState(false);
  const current = tags?.find(tag => tag.name === editing);
  const stale = Boolean(editing && current?.target !== expected);
  const [notice, setNotice] = useState("");
  const [deleting, setDeleting] = useState<string>();
  const busy = useRef(false);

  useEffect(() => {
    if (fixtureTags) return;
    const controller = new AbortController();
    listTags(path, controller.signal).then(result => {
      if (!controller.signal.aborted) setTags(result);
    }).catch(cause => {
      if (!controller.signal.aborted) setError(asFailure(cause));
    }).finally(() => {
      if (!controller.signal.aborted) setPending(false);
    });
    return () => controller.abort();
  }, [path, fixtureTags]);

  function clearMessages() {
    setError(undefined);
    setNotice("");
  }

  async function handleWriteFailure(cause: unknown) {
    const failure = asFailure(cause, true);
    setError(failure);
    if (failure.uncertain || failure.kind === "conflict") {
      setReviewRequired(true);
      try {
        const latest = await listTags(path);
        setTags(latest);
        if (!failure.uncertain) setReviewRequired(false);
      } catch (readError) {
        if (asFailure(readError).kind === "forbidden") {
          setTags(undefined); setName(""); setTarget(""); setEditing(undefined); setError(asFailure(readError));
        }
      }
    }
  }

  async function refresh() {
    if (busy.current || (error?.retryAt ?? 0) > Date.now()) return;
    busy.current = true;
    setPending(true);
    setDeleting(undefined);
    clearMessages();
    try {
      setTags(await listTags(path));
      setReviewRequired(false);
      setNotice("tag_refreshed");
    } catch (cause) {
      setError(asFailure(cause));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy.current || reviewRequired || stale || !name.trim() || !target.trim()) return;
    busy.current = true;
    setPending(true);
    clearMessages();
    try {
      const result = editing
        ? await browserWrite<{ tag: RepositoryTag }>(path, "PATCH", { name: editing, target: target.trim(), expected })
        : await browserWrite<{ tag: RepositoryTag }>(path, "POST", { name: name.trim(), target: target.trim() });
      const next = result.tag;
      setTags(rows => editing
        ? rows?.map(row => row.name === editing ? next : row)
        : [next, ...(rows ?? [])]);
      setName("");
      setTarget("");
      setEditing(undefined);
      setNotice(editing ? "tag_saved" : "tag_created");
    } catch (cause) {
      await handleWriteFailure(cause);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  async function remove(tag: RepositoryTag) {
    if (busy.current || reviewRequired) return;
    busy.current = true;
    setPending(true);
    setDeleting(tag.name);
    clearMessages();
    try {
      await browserWrite(path, "DELETE", { name: tag.name, expected: tag.target });
      setTags(rows => rows?.filter(row => row.name !== tag.name));
      if (editing === tag.name) {
        setEditing(undefined);
        setName("");
        setTarget("");
      }
      setNotice("tag_deleted");
    } catch (cause) {
      await handleWriteFailure(cause);
    } finally {
      busy.current = false;
      setPending(false);
      setDeleting(undefined);
    }
  }

  function startEdit(tag: RepositoryTag) {
    clearMessages();
    setExpected(tag.target);
    setEditing(tag.name);
    setName(tag.name);
    setTarget(tag.target);
    setDeleting(undefined);
  }

  function cancelEdit() {
    setEditing(undefined);
    setName("");
    setTarget("");
    clearMessages();
  }

  const field = "og-input mt-2";
  return <section className="panel" aria-labelledby="repository-tags-heading" aria-busy={pending}>
    <div className="panel-heading min-h-16">
      <div>
        <h1 id="repository-tags-heading" className="font-semibold">{t("tags_title")}</h1>
        <p className="mt-1 text-xs text-muted-foreground">{t(canManage ? "tags_intro" : "tags_read_only")}</p>
      </div>
      {!fixtureTags && <Button size="sm" variant="outline" disabled={pending} onClick={() => void refresh()}>
        <RefreshCw aria-hidden />{t("tags_refresh")}
      </Button>}
    </div>
    {canManage && <form onSubmit={submit} className="grid gap-4 border-b border-border p-4 sm:p-5">
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <label className="min-w-0 text-xs text-muted-foreground">{t("tag_name")}
          <input className={field} required maxLength={240} disabled={pending || Boolean(editing)} value={name} onChange={event => setName(event.target.value)} placeholder={t("tag_name_placeholder")} />
        </label>
        <label className="min-w-0 text-xs text-muted-foreground">{t("tag_target")}
          <input className={`${field} font-mono text-xs`} required maxLength={512} disabled={pending} value={target} onChange={event => setTarget(event.target.value)} placeholder={t("tag_target_placeholder")} />
        </label>
      </div>
      {stale && <div className="grid justify-items-start gap-2 text-xs text-[var(--amber)]" role="status">
        {current ? <>
          <p className="break-all">{t("tag_check_target", { target: current.target })}</p>
          <Button size="sm" variant="outline" disabled={pending || reviewRequired} onClick={() => { setExpected(current.target); clearMessages(); }}>{t("tag_use_target")}</Button>
        </> : t("tag_missing")}
      </div>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending || reviewRequired || stale || !name.trim() || !target.trim()}>{editing ? t("tag_save") : t("tag_create")}</Button>
        {editing && <Button type="button" variant="outline" disabled={pending || reviewRequired} onClick={cancelEdit}>{t("tag_cancel")}</Button>}
      </div>
    </form>}
    {pending && !tags && <p role="status" className="px-4 py-4 text-sm sm:px-5">{t("tags_loading")}</p>}
    {notice && <p role="status" className="px-4 py-3 text-sm text-primary sm:px-5">{t(notice)}</p>}
    {error && <RequestFailure failure={error} message={error.kind === "conflict" ? t("tag_error_conflict") : error.uncertain ? t("tag_error_unavailable") : undefined} />}
    {!pending && tags?.length === 0 && <div className="px-4 py-10 text-center text-sm text-muted-foreground sm:px-5"><TagIcon className="mx-auto mb-2 size-5" aria-hidden />{t("tags_empty")}</div>}
    {!!tags?.length && <div className="divide-y divide-border">
      {tags.map(tag => <article key={tag.name} className="grid min-w-0 gap-3 p-4 sm:grid-cols-[minmax(10rem,1fr)_minmax(0,1.5fr)_auto] sm:items-center sm:px-5">
        <code className="min-w-0 break-all text-sm text-primary">{tag.name}</code>
        <code className="min-w-0 break-all text-xs text-muted-foreground">{tag.target}</code>
        {canManage && (deleting === tag.name ? <div className="flex flex-wrap gap-2 sm:justify-end">
          <span className="self-center text-xs text-destructive">{t("tag_delete_warning")}</span>
          <Button size="sm" variant="destructive" disabled={pending} onClick={() => void remove(tag)}>{t("tag_confirm_delete")}</Button>
          <Button size="sm" variant="outline" disabled={pending} onClick={() => setDeleting(undefined)}>{t("tag_cancel")}</Button>
        </div> : <div className="flex flex-wrap gap-2 sm:justify-end">
          <Button size="sm" variant="outline" disabled={pending || reviewRequired} onClick={() => startEdit(tag)}>{t("tag_edit")}</Button>
          <Button size="sm" variant="destructive" disabled={pending || reviewRequired} onClick={() => { clearMessages(); setDeleting(tag.name); }}><Trash2 aria-hidden />{t("tag_delete")}</Button>
        </div>)}
      </article>)}
    </div>}
  </section>;
}

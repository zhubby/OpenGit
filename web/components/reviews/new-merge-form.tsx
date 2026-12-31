/**
 * [INPUT]: 目标仓库、可写来源、目标分支列表和默认分支。
 * [OUTPUT]: 主题化分支及 Fork 下拉、富文本、草稿和普通或跨仓合并请求创建。响应丢失后仅提供核对入口。
 * [POS]: 独立 MR 新建表单，切换来源时清空旧选择并取消在途请求，失败保留正文。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { repositoryPath } from "@/lib/resource-routes";
import { asFailure, type WriteFailure } from "@/lib/api/browser-write";
import { RequestFailure } from "@/components/ui/request-failure";
import { mergeFetch } from "@/lib/reviews-live/browser";
import type { LiveMergeItem } from "@/lib/reviews-live/projection";
import { MergeDescription, mergeContentError } from "./merge-description";

type Props = { repo: string; sources: string[]; branches: string[]; defaultBranch: string };

async function readForkBranches(source: string, signal: AbortSignal) {
  const refs = await mergeFetch<{ dataBase64: string }>(`/api/repos/${source}/code?action=refs`, "GET", undefined, undefined, signal);
  const text = new TextDecoder().decode(Uint8Array.from(atob(refs.dataBase64), char => char.charCodeAt(0)));
  return Array.from(text.matchAll(/^refs\/heads\/(\S+) [0-9a-f]{40}$/gm), match => match[1]);
}

const option = (value: string) => ({ value, label: value });

export function NewMergeForm({ repo, sources, branches, defaultBranch }: Props) {
  const t = useTranslations("reviews");
  const common = useTranslations("common");
  const router = useRouter();
  const listPath = repositoryPath(repo) + "/pulls";
  const [source, setSource] = useState(sources[0]);
  const [base, setBase] = useState(branches.includes(defaultBranch) ? defaultBranch : branches[0]);
  const [head, setHead] = useState("");
  const [forkBranches, setForkBranches] = useState<string[]>();
  const [forkError, setForkError] = useState<WriteFailure>();
  const [attempt, setAttempt] = useState(0);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [labelsText, setLabelsText] = useState("");
  const [assignee, setAssignee] = useState("");
  const [milestone, setMilestone] = useState("");
  const [reviewersText, setReviewersText] = useState("");
  const [draft, setDraft] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<WriteFailure>();
  const busy = useRef(false);
  const fork = source !== repo;
  const heads = fork ? forkBranches : branches;
  const sameBranch = !fork && head === base;
  const invalid = !title.trim() || !!mergeContentError(title, body) || sameBranch
    || !sources.includes(source) || !branches.includes(base) || !heads?.includes(head);

  useEffect(() => {
    if (source === repo) return;
    const controller = new AbortController();
    readForkBranches(source, controller.signal).then(items => {
      if (!controller.signal.aborted) setForkBranches(items);
    }).catch(cause => {
      if (!controller.signal.aborted) setForkError(asFailure(cause));
    });
    return () => controller.abort();
  }, [source, repo, attempt]);

  function changeSource(value: string) {
    setSource(value);
    setHead("");
    setForkBranches(undefined);
    setForkError(undefined);
    if (!error?.uncertain) setError(undefined);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current || invalid || error?.uncertain) return;
    busy.current = true;
    setPending(true);
    setError(undefined);
    try {
      const split = (value: string) => value.split(",").map(item => item.trim()).filter(Boolean);
      const input = { title, body, head, base, draft, labels: split(labelsText), assignee: assignee.trim(), milestone: milestone.trim(), reviewers: split(reviewersText), ...(fork ? { source } : {}) };
      const { item } = await mergeFetch<{ item: LiveMergeItem }>(`/api/repos/${repo}/pulls`, "POST", input);
      router.push(`${listPath}/${item.number}`);
      router.refresh();
    } catch (cause) {
      busy.current = false;
      setPending(false);
      setError(asFailure(cause, true));
    }
  }

  const placeholder = forkError ? t("branch_load_failed") : !heads ? common("loading")
    : heads.length ? t("choose_branch") : t("no_source_branches");
  return <form className="grid min-w-0 grid-cols-1 gap-5 p-4 sm:p-5" aria-label={t("new_mr")} onSubmit={submit}>
    <div className="grid min-w-0 grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
      <MergeDescription title={title} body={body} pending={pending} onTitle={setTitle} onBody={setBody} />
      <div className="grid min-w-0 grid-cols-1 gap-5 text-sm">
        <Select label={t("field_source")} options={sources.map(option)} value={source} disabled={pending} onChange={changeSource} />
        <Select label={t("field_head")} options={[{ value: "", label: placeholder }, ...(heads ?? []).map(option)]}
          value={head} disabled={pending || !heads?.length} onChange={setHead} />
        {forkError && <RequestFailure failure={forkError} onRetry={() => { setForkError(undefined); setAttempt(value => value + 1); }} />}
        <Select label={t("field_base")} options={branches.map(option)} value={base} disabled={pending} onChange={setBase} />
        {sameBranch && <p role="alert" className="text-xs text-[var(--amber)]">{t("same_branch")}</p>}
        {fork && <p className="text-xs leading-5 text-[var(--amber)]">{t("fork_visibility", { repo })}</p>}
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={draft} disabled={pending} onChange={event => setDraft(event.target.checked)} />{t("draft")}
        </label>
        <label className="grid gap-1 text-xs">{t("labels_field")}<input className="w-full border border-border bg-background p-2 text-sm" value={labelsText} disabled={pending} onChange={event => setLabelsText(event.target.value)} placeholder={t("comma_separated")} /></label>
        <label className="grid gap-1 text-xs">{t("assignee_field")}<input className="w-full border border-border bg-background p-2 text-sm" value={assignee} disabled={pending} onChange={event => setAssignee(event.target.value)} /></label>
        <label className="grid gap-1 text-xs">{t("milestone_field")}<input className="w-full border border-border bg-background p-2 text-sm" value={milestone} disabled={pending} onChange={event => setMilestone(event.target.value)} /></label>
        <label className="grid gap-1 text-xs">{t("reviewers_field")}<input className="w-full border border-border bg-background p-2 text-sm" value={reviewersText} disabled={pending} onChange={event => setReviewersText(event.target.value)} placeholder={t("comma_separated")} /></label>
      </div>
    </div>
    {error && <RequestFailure failure={error} />}
    {error?.uncertain && <div className="grid gap-2 text-sm">
      <p>{t("create_no_retry")}</p>
      <Link href={listPath} target="_blank" rel="noopener" className="terminal-link">{t("verify_request")}</Link>
    </div>}
    <div className="flex flex-wrap gap-3">
      <Button type="submit" disabled={pending || invalid || error?.uncertain}>{t(pending ? "saving" : "create_mr")}</Button>
      {!pending && <Button variant="outline" asChild><Link href={listPath}>{t("cancel")}</Link></Button>}
    </div>
  </form>;
}

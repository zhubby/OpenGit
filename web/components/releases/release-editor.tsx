/**
 * [INPUT]: 创建或编辑字段、Git 目标选项、仓库路径和真实 BFF 写入接口。
 * [OUTPUT]: 独立表单用标题或所选 Git 引用确定版本，富文本说明、上传和发布分步保存。
 * [POS]: Release 真实写入界面，权限最终由 OpenGit 执行。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";
import { releaseHref, repositoryPath } from "@/lib/resource-routes";
import { useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { GitBranch, Tag } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { browserWrite, WriteFailure } from "@/lib/api/browser-write";
import type { LiveRelease } from "@/lib/releases-live/contracts";
import { releaseIdentifier } from "@/lib/releases-live/targets";
import { RichTextEditor } from "@/components/rich-text/editor";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";

function key(value: string) {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

async function upload(path: string, file: File) {
  const csrf = await fetch("/api/auth/csrf", { cache: "no-store" });
  const proof = await csrf.json();
  if (!csrf.ok || typeof proof.data?.token !== "string") throw new WriteFailure("unavailable");
  const response = await fetch(path, { method: "POST", headers: { "x-csrf-token": proof.data.token, "x-asset-name-b64url": key(file.name), "x-asset-size": String(file.size) }, body: file });
  if (!response.ok) throw new WriteFailure(response.status === 403 ? "forbidden" : response.status === 400 || response.status === 413 ? "invalid" : "unavailable");
}

type Props = { repo: string; item?: LiveRelease; targets: string[]; usedTags?: string[] };
type Result = { release: LiveRelease };

export function ReleaseEditor({ repo, item, targets, usedTags = [] }: Props) {
  const t = useTranslations("releases");
  const router = useRouter();
  const busy = useRef(false);
  const attempt = useRef<{ payload: string; key: string } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [current, setCurrent] = useState(item);
  const [name, setName] = useState(item?.title ?? "");
  const [target, setTarget] = useState(item?.target ?? targets[0] ?? "");
  const [body, setBody] = useState(item?.body ?? "");
  const [draft, setDraft] = useState(item?.draft ?? true);
  const [prerelease, setPrerelease] = useState(item?.prerelease ?? false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [pending, setPending] = useState(false);
  const route = `/api/repos/${repo}/releases`;
  const tag = current?.tag ?? releaseIdentifier(name, target);
  const published = current?.draft === false;
  const options = (targets.includes(target) ? targets : [target, ...targets]).map(value => {
    const isTag = value.startsWith("refs/tags/");
    const ref = value.replace(/^refs\/(heads|tags)\//, "");
    return {
      value, label: isTag ? t("target_tag", { ref }) : ref || tag,
      icon: isTag ? <Tag size={16} aria-hidden /> : <GitBranch size={16} aria-hidden />,
    };
  });

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    setSaved(false);
    try {
      const file = fileInput.current?.files?.[0];
      const encoder = new TextEncoder();
      if (!name.trim() || !tag || encoder.encode(name).length > 240 || encoder.encode(body).length > 65536 ||
          (file && (file.size > 1024 ** 3 || encoder.encode(file.name).length > 255))) throw new WriteFailure("invalid");
      if (!current && usedTags.includes(tag)) {
        setError(t("duplicate_version", { version: tag }));
        return;
      }

      // 附件只能写进草稿。保留每次成功返回的版本，失败重试时更新原草稿。
      const fields = { target, name: name.trim(), body, draft: !!file || draft, prerelease };
      let result: Result;
      if (current) {
        result = await browserWrite<Result>(`${route}/${current.key}`, "PATCH", { ...fields, version: current.version });
      } else {
        const data = { ...fields, tag };
        const payload = JSON.stringify(data);
        if (attempt.current?.payload !== payload) attempt.current = { payload, key: crypto.randomUUID() };
        result = await browserWrite<Result>(route, "POST", data, attempt.current.key);
      }
      setCurrent(result.release);
      if (file) {
        const path = `${route}/${result.release.key}`;
        await upload(path + "/assets", file);
        if (fileInput.current) fileInput.current.value = "";
        if (!draft) {
          result = await browserWrite<Result>(path, "PATCH", { ...fields, draft: false, version: result.release.version });
          setCurrent(result.release);
        }
      }
      if (item) setSaved(true);
      else router.push(releaseHref(repo, result.release.tag));
      router.refresh();
    } catch (cause) {
      setError(t(`write_${cause instanceof WriteFailure ? cause.kind : "unavailable"}`));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return <form onSubmit={submit} className="grid min-w-0 grid-cols-1 gap-5 p-4 text-sm sm:p-5"
    aria-label={t(item ? "edit_release" : "create_release")}>
    <fieldset disabled={pending} className="grid min-w-0 grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
      <div className="grid min-w-0 grid-cols-1 gap-4">
        <label><span className="flex h-7 items-center">{t("title")}</span>
          <input required maxLength={240} value={name} onChange={event => setName(event.target.value)}
            className="mt-2 block w-full min-w-0 border border-border bg-background p-3 focus:border-primary focus:outline-none" />
        </label>
        <RichTextEditor label={t("release_notes")} value={body} disabled={pending} onChange={setBody} />
      </div>
      <div className="grid min-w-0 grid-cols-1 gap-5 lg:pt-1.5">
        <div className="grid min-w-0 gap-2">
          <Select label={t("target")} options={options} value={target} onChange={setTarget} disabled={pending || published} />
          {!item && <p className="text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">
            {tag ? t("version_preview", { version: tag }) : t("version_hint")}
          </p>}
        </div>
        <div className="flex flex-wrap gap-5 border-t border-border pt-5">
          <label className="flex items-center gap-2"><input type="checkbox" disabled={published} checked={draft} onChange={event => setDraft(event.target.checked)} />{t("draft")}</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={prerelease} onChange={event => setPrerelease(event.target.checked)} />{t("preview")}</label>
        </div>
        {!published && <label className="min-w-0 border-t border-border pt-5">{t("asset_upload")}
          <input ref={fileInput} type="file" className="mt-2 block w-full min-w-0 truncate text-xs file:mr-2 file:cursor-pointer file:border file:border-border file:bg-muted file:p-2" />
          <span className="mt-2 block text-xs leading-5 text-muted-foreground">{t("asset_upload_hint")}</span>
        </label>}
      </div>
    </fieldset>
    {error && <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">{error}
      {!item && current?.draft && <> <Link className="terminal-link" href={releaseHref(repo, current.tag)}>{t("open_draft")}</Link></>}
    </p>}
    {saved && <p role="status" className="text-sm text-primary">{t("saved")}</p>}
    <div className="flex flex-wrap gap-3">
      <Button type="submit" disabled={pending}>{pending ? t("saving") : t(current ? "save_release" : "create_release")}</Button>
      {!item && !pending && <Button variant="outline" asChild><Link href={repositoryPath(repo) + "/releases"}>{t("cancel")}</Link></Button>}
    </div>
  </form>;
}

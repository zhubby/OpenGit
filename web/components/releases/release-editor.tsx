/**
 * [INPUT]: 创建或编辑字段、Git 目标选项、仓库路径和真实 BFF 写入接口。
 * [OUTPUT]: 分步核对草稿、附件和发布，响应丢失时逐块比对同名附件，冲突保留输入。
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
import { asFailure, browserWrite, csrfToken, readFailure, WriteFailure } from "@/lib/api/browser-write";
import { RequestFailure, useRetrySeconds } from "@/components/ui/request-failure";
import { createAttempt, receipt, readResource, type Attempt } from "@/lib/api/recovery";
import { releaseRouteKey, type LiveRelease } from "@/lib/releases-live/contracts";
import { releaseIdentifier } from "@/lib/releases-live/targets";
import { RichTextEditor } from "@/components/rich-text/editor";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";

async function upload(path: string, file: File) {
  const response = await fetch(path, {
    method: "POST", redirect: "error", body: file,
    headers: { "x-csrf-token": await csrfToken(), "x-asset-name-b64url": releaseRouteKey(file.name), "x-asset-size": String(file.size) },
  });
  if (!response.ok) throw await readFailure(response, true);
  const { asset } = (await response.json()).data;
  if (asset?.name !== file.name || asset.size !== String(file.size) || !asset.sha256) throw new Error();
}

// BFF 校验下载流的 SHA-256 和长度。按块比对本地文件，避免把 1 GiB 的附件整体读入内存。
async function matchesAsset(path: string, file: File, asset: LiveRelease["assets"][number]) {
  if (asset.name !== file.name || asset.size !== String(file.size)) return false;
  const response = await fetch(path + "/assets/" + releaseRouteKey(file.name), { cache: "no-store", redirect: "error" });
  if (!response.ok) throw await readFailure(response);
  const reader = response.body?.getReader();
  if (!reader) throw new Error();
  let offset = 0;
  try {
    if (!/^[0-9a-f]{64}$/.test(asset.sha256) || response.headers.get("x-content-sha256") !== asset.sha256) throw new Error();
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        if (offset !== file.size) throw new Error();
        return true;
      }
      const local = new Uint8Array(await file.slice(offset, offset + value.length).arrayBuffer());
      if (local.length !== value.length || !value.every((byte, index) => local[index] === byte)) return false;
      offset += value.length;
    }
  } finally { await reader.cancel().catch(() => {}); }
}

type Props = { repo: string; item?: LiveRelease; targets: string[]; usedTags?: string[] };
type Result = { release: LiveRelease };

export function ReleaseEditor({ repo, item, targets, usedTags = [] }: Props) {
  const t = useTranslations("releases");
  const router = useRouter();
  const busy = useRef(false);
  const attempt = useRef<Attempt | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [current, setCurrent] = useState(item);
  const [name, setName] = useState(item?.title ?? "");
  const [target, setTarget] = useState(item?.target ?? targets[0] ?? "");
  const [body, setBody] = useState(item?.body ?? "");
  const [draft, setDraft] = useState(item?.draft ?? true);
  const [prerelease, setPrerelease] = useState(item?.prerelease ?? false);
  const [error, setError] = useState<WriteFailure>();
  const [latest, setLatest] = useState<LiveRelease>();
  const [assetMatch, setAssetMatch] = useState<boolean>();
  const { waiting } = useRetrySeconds(error?.retryAt);
  const [verify, setVerify] = useState<"create" | "edit" | "asset">();
  const [uploading, setUploading] = useState(false);
  const [assetName, setAssetName] = useState("");
  const [done, setDone] = useState(false);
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

  const locked = pending || done || !!verify || waiting;
  function fail(failure: WriteFailure) {
    if (failure.kind === "forbidden" && failure.code !== "CSRF_REQUIRED") {
      setName(""); setTarget(""); setBody(""); setAssetName("");
      setLatest(undefined); setCurrent(undefined); setVerify(undefined);
      attempt.current = null;
      if (fileInput.current) fileInput.current.value = "";
    }
    setError(failure);
  }
  function confirmAsset(file: File) {
    setAssetName(file.name);
    if (fileInput.current) fileInput.current.value = "";
  }
  async function check(step: "create" | "edit" | "asset", key: string) {
    let checkingReceipt = step === "create";
    setVerify(step);
    setAssetMatch(undefined);
    setPending(true);
    try {
      if (step === "create") {
        if (!attempt.current) throw new Error();
        const result = await receipt(repo, "create_release", attempt.current.key);
        checkingReceipt = false;
        if (result.tag !== tag) throw new Error();
      }
      const { release } = await readResource<Result>(`${route}/${key}`);
      if (release?.tag !== tag || !release.version) throw new Error();
      const file = fileInput.current?.files?.[0];
      const asset = file && release.assets.find(entry => entry.name === file.name);
      if (file && asset) setAssetMatch(await matchesAsset(`${route}/${key}`, file, asset));
      setLatest(release);
      setError(undefined);
    } catch (cause) {
      const failure = asFailure(cause);
      if (checkingReceipt && failure.status === 404) setVerify(undefined);
      else fail(failure);
    } finally { setPending(false); }
  }
  function accept(release: LiveRelease, keepDraft: boolean) {
    if (!keepDraft) {
      setName(release.title); setBody(release.body); setPrerelease(release.prerelease);
    }
    if (!keepDraft || !release.draft) {
      setTarget(release.target); setDraft(release.draft);
      if (fileInput.current) fileInput.current.value = "";
    }
    const file = fileInput.current?.files?.[0];
    if (keepDraft && file && assetMatch === true) confirmAsset(file);
    if (keepDraft && file && assetMatch === false) {
      if (fileInput.current) fileInput.current.value = "";
      setDraft(true);
    }
    setCurrent(release); setLatest(undefined); setVerify(undefined); setError(undefined);
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy.current || locked) return;
    busy.current = true;
    setPending(true);
    setError(undefined);
    setSaved(false);
    let step: "create" | "edit" | "asset" = current ? "edit" : "create";
    try {
      const file = fileInput.current?.files?.[0];
      const encoder = new TextEncoder();
      if (!name.trim() || !tag || encoder.encode(name).length > 240 || encoder.encode(body).length > 65536 ||
          (file && (file.size > 1024 ** 3 || encoder.encode(file.name).length > 255))) throw new WriteFailure("invalid");
      if (!current && usedTags.includes(tag)) throw new WriteFailure("conflict", "DUPLICATE_TAG");
      const fields = { target, name: name.trim(), body, draft: !!file || draft, prerelease };
      let release = current;
      if (!release) {
        const data = { ...fields, tag };
        attempt.current = createAttempt(data, attempt.current);
        release = (await browserWrite<Result>(route, "POST", data, attempt.current.key)).release;
      } else if (release.target !== target || release.title !== fields.name || release.body !== body ||
                 release.draft !== fields.draft || release.prerelease !== prerelease) {
        release = (await browserWrite<Result>(`${route}/${release.key}`, "PATCH", { ...fields, version: release.version })).release;
      }
      if (!release?.version || release.tag !== tag) throw new Error();
      setCurrent(release);
      if (file) {
        step = "asset";
        const path = `${route}/${release.key}`;
        setUploading(true);
        await upload(path + "/assets", file);
        confirmAsset(file);
        setUploading(false);
        if (!draft) {
          step = "edit";
          release = (await browserWrite<Result>(path, "PATCH", { ...fields, draft: false, version: release.version })).release;
          setCurrent(release);
        }
      }
      if (item) setSaved(true);
      else { setDone(true); router.push(releaseHref(repo, release.tag)); }
      router.refresh();
    } catch (cause) {
      const failure = asFailure(cause, true);
      fail(failure);
      setUploading(false);
      if (failure.uncertain || (failure.kind === "conflict" && step !== "create")) {
        if (failure.retryAt) setVerify(step);
        else await check(step, releaseRouteKey(tag));
      }
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  if (error?.kind === "forbidden" && error.code !== "CSRF_REQUIRED") return <RequestFailure failure={error} />;
  const existingAsset = latest?.assets.find(asset => asset.name === fileInput.current?.files?.[0]?.name);
  return <form onSubmit={submit} className="grid min-w-0 grid-cols-1 gap-5 p-4 text-sm sm:p-5"
    aria-label={t(item ? "edit_release" : "create_release")}>
    <fieldset disabled={locked} className="grid min-w-0 grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
      <div className="grid min-w-0 grid-cols-1 gap-4">
        <label><span className="flex h-7 items-center">{t("title")}</span>
          <input required maxLength={240} value={name} onChange={event => setName(event.target.value)}
            className="mt-2 block w-full min-w-0 border border-border bg-background p-3 focus:border-primary focus:outline-none" />
        </label>
        <RichTextEditor label={t("release_notes")} value={body} disabled={locked} onChange={setBody} />
      </div>
      <div className="grid min-w-0 grid-cols-1 gap-5 lg:pt-1.5">
        <div className="grid min-w-0 gap-2">
          <Select label={t("target")} options={options} value={target} onChange={setTarget} disabled={locked || published} />
          {!item && <p className="text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">
            {tag ? t("version_preview", { version: tag }) : t("version_hint")}
          </p>}
        </div>
        <div className="flex flex-wrap gap-5 border-t border-border pt-5">
          <label className="flex items-center gap-2"><input type="checkbox" disabled={published} checked={draft} onChange={event => setDraft(event.target.checked)} />{t("draft")}</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={prerelease} onChange={event => setPrerelease(event.target.checked)} />{t("preview")}</label>
        </div>
        {!published && <label className="min-w-0 border-t border-border pt-5">{t("asset_upload")}
          <input ref={fileInput} type="file" onChange={() => { setAssetName(""); setSaved(false); }} className="mt-2 block w-full min-w-0 truncate text-xs file:mr-2 file:cursor-pointer file:border file:border-border file:bg-muted file:p-2" />
          <span className="mt-2 block text-xs leading-5 text-muted-foreground">{t("asset_upload_hint")}</span>
        </label>}
      </div>
    </fieldset>
    {error && <RequestFailure failure={error} message={error.code === "DUPLICATE_TAG" ? t("duplicate_version", { version: tag }) :
      error.kind === "invalid" ? t("write_invalid") : error.kind === "conflict" ? t("write_conflict") : undefined} />}
    {verify && !latest && <Button disabled={pending || waiting} variant="outline" onClick={() => void check(verify, releaseRouteKey(tag))}>{t("refresh_release")}</Button>}
    {latest && <section className="grid min-w-0 grid-cols-1 gap-2 border border-border p-3 text-xs [overflow-wrap:anywhere]" aria-live="polite">
      <strong>{t("server_version", { version: latest.version })}</strong>
      <p>{latest.title} · {latest.target} · {t(latest.draft ? "draft" : "live_release")}{latest.prerelease && " · " + t("preview")}</p>
      <pre className="max-h-60 overflow-auto whitespace-pre-wrap">{latest.body}</pre>
      {existingAsset ? <>
        <p>{t(assetMatch ? "asset_verified" : "asset_mismatch")}</p>
        <code>{existingAsset.name} · {existingAsset.size} B · {existingAsset.sha256}</code>
      </> : verify === "asset" && <p>{t("asset_missing")}</p>}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={pending} onClick={() => accept(latest, false)}>{t("use_server")}</Button>
        <Button variant="outline" className="h-auto min-h-10 max-w-full whitespace-normal" disabled={pending} onClick={() => accept(latest, true)}>{t(assetMatch ? "asset_verify" : "keep_draft")}</Button>
      </div>
    </section>}
    {uploading && <p role="status">{t("asset_uploading")}</p>}
    {!item && current?.draft && !done && <Link className="terminal-link" href={releaseHref(repo, current.tag)}>{t("open_draft")}</Link>}
    {assetName && !saved && <p role="status" className="text-xs text-primary [overflow-wrap:anywhere]">{t("asset_saved", { name: assetName })}</p>}
    {saved && <p role="status" className="text-sm text-primary">{t("saved")}</p>}
    <div className="flex flex-wrap gap-3">
      <Button type="submit" disabled={locked}>{pending ? t("saving") : t(current ? "save_release" : "create_release")}</Button>
      {!item && !pending && <Button variant="outline" asChild><Link href={repositoryPath(repo) + "/releases"}>{t("cancel")}</Link></Button>}
    </div>
  </form>;
}

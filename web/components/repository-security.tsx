/**
 * [INPUT]: 仓库路径和现有部署密钥摘要。
 * [OUTPUT]: 双语部署密钥管理与提交签名验证表单，保留提交标识、签名者和指纹原文。
 * [POS]: 仓库设置安全分区。
 * [PROTOCOL]: Update this header, then check AGENTS.md
 */
"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { browserWrite } from "@/lib/api/browser-write";

type Key = { id: string; title: string; fingerprint: string; publicKey: string; writable: boolean; expires: string; lastUsed: string };
type Signature = { oid: string; signer: string; fingerprint: string; verified: boolean };

export function RepositorySecurity({ owner, name, initialKeys }: { owner: string; name: string; initialKeys: Key[] }) {
  const t = useTranslations("repository");
  const base = `/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  const [keys, setKeys] = useState(initialKeys);
  const [title, setTitle] = useState("");
  const [publicKey, setPublicKey] = useState("");
  const [writable, setWritable] = useState(false);
  const [oid, setOid] = useState("");
  const [signature, setSignature] = useState<Signature | null>(null);
  const [message, setMessage] = useState("");

  async function add(event: React.FormEvent) {
    event.preventDefault();
    try {
      const result = await browserWrite<{ key: Key }>(`${base}/deploy-keys`, "POST", { title, publicKey, writable });
      setKeys(rows => [...rows, result.key]);
      setTitle("");
      setPublicKey("");
      setMessage(t("deploy_key_added"));
    } catch { setMessage(t("deploy_key_add_failed")); }
  }

  async function remove(item: Key) {
    if (!window.confirm(t("deploy_key_confirm", { title: item.title }))) return;
    try {
      await browserWrite(`${base}/deploy-keys/${encodeURIComponent(item.id)}`, "DELETE", {});
      setKeys(rows => rows.filter(row => row.id !== item.id));
      setMessage(t("deploy_key_deleted"));
    } catch { setMessage(t("deploy_key_delete_failed")); }
  }

  async function verify() {
    setSignature(null);
    setMessage("");
    try {
      const response = await fetch(`${base}/signature?oid=${encodeURIComponent(oid)}`, { cache: "no-store" });
      if (!response.ok) throw new Error();
      const { data } = await response.json() as { data: { signature: Signature } };
      setSignature(data.signature);
    } catch { setMessage(t("signature_failed")); }
  }

  return <div className="min-w-0 space-y-5">
    <section className="panel p-5">
      <h2 className="text-lg font-semibold">{t("deploy_keys")}</h2>
      <div className="mt-4 space-y-2">
        {keys.map(item => <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 border border-border p-3 text-sm">
          <span className="min-w-0 break-all">
            <b>{item.title}</b>
            <span className="mt-1 block text-xs text-muted-foreground">
              {item.fingerprint || item.id} · {t(item.writable ? "deploy_key_writable" : "deploy_key_read_only")}
            </span>
          </span>
          <button type="button" onClick={() => void remove(item)} className="text-xs text-destructive">{t("deploy_key_delete")}</button>
        </div>)}
        {!keys.length && <p className="text-sm text-muted-foreground">{t("deploy_key_empty")}</p>}
      </div>
      <form onSubmit={add} className="mt-5 grid gap-2">
        <input required value={title} onChange={event => setTitle(event.target.value)}
          aria-label={t("deploy_key_title")} placeholder={t("deploy_key_title")}
          className="min-h-11 min-w-0 border border-border bg-background px-3 text-sm" />
        <textarea required value={publicKey} onChange={event => setPublicKey(event.target.value)}
          aria-label={t("deploy_key_public")} placeholder={t("deploy_key_public")} rows={3}
          className="min-w-0 border border-border bg-background px-3 py-2 text-sm" />
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={writable} onChange={event => setWritable(event.target.checked)} />
          {t("deploy_key_allow_write")}
        </label>
        <button className="w-fit min-h-10 border border-primary px-4 text-xs text-primary" type="submit">{t("deploy_key_add")}</button>
      </form>
    </section>
    <section className="panel p-5">
      <h2 className="text-lg font-semibold">{t("verify_signature")}</h2>
      <div className="mt-4 flex flex-wrap gap-2">
        <input value={oid} onChange={event => { setOid(event.target.value); setSignature(null); }}
          aria-label={t("signature_oid")} placeholder={t("signature_oid")} className="min-h-11 min-w-0 flex-1 border border-border bg-background px-3 text-sm" />
        <button type="button" onClick={() => void verify()} disabled={!oid}
          className="min-h-11 border border-primary px-4 text-xs text-primary">{t("signature_verify")}</button>
      </div>
      {signature && <div className="mt-4 space-y-2 break-all border border-border p-3 text-xs">
        <p role="status">{t(signature.verified ? "signature_verified" : "signature_unverified")}</p>
        <p>{t("signature_oid")} · <code>{signature.oid}</code></p>
        {signature.signer && <p>{t("signature_signer")} · {signature.signer}</p>}
        {signature.fingerprint && <p>{t("signature_fingerprint")} · <code>{signature.fingerprint}</code></p>}
      </div>}
    </section>
    {message && <p role="status" className="text-xs text-muted-foreground">{message}</p>}
  </div>;
}

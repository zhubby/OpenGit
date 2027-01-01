/**
 * [INPUT]: 仓库设置双语词典以及不含公钥材料的只读和可写部署密钥样例。
 * [OUTPUT]: 校验密钥列表、读写权限、空态和提交签名验证控件的本地化。
 * [POS]: Playwright 离线组件回归，不访问服务或操作真实密钥。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "@playwright/test";
import { NextIntlClientProvider } from "next-intl";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RepositorySecurity } from "../components/repository-security";
import en from "../messages/en/repository.json";
import zh from "../messages/zh-CN/repository.json";

const keys = [false, true].map((writable, index) => ({
  id: String(index + 1), title: "Runner-" + index, writable, publicKey: "",
  fingerprint: "fixture-fingerprint-" + index, expires: "0", lastUsed: "0",
}));

for (const [locale, repository] of [["en", en], ["zh-CN", zh]] as const) {
  test(`localizes deploy key permissions and signature controls in ${locale}`, () => {
    function render(initialKeys: typeof keys) {
      const props = {
        locale, messages: { repository }, timeZone: "UTC",
        children: createElement(RepositorySecurity, { owner: "alice", name: "demo", initialKeys }),
      };
      return renderToStaticMarkup(createElement(NextIntlClientProvider, props));
    }
    expect(render([])).toContain(repository.deploy_key_empty);
    const html = render(keys);
    expect(html).not.toContain(repository.deploy_key_empty);
    for (const label of [repository.deploy_keys,
      repository.deploy_key_delete, repository.deploy_key_allow_write, repository.deploy_key_add,
      repository.verify_signature, repository.signature_verify]) expect(html).toContain(">" + label + "<");
    for (const label of [repository.deploy_key_title, repository.deploy_key_public, repository.signature_oid]) {
      expect(html).toContain(`aria-label="${label}"`);
      expect(html).toContain(`placeholder="${label}"`);
    }
    for (const key of keys) {
      expect(html).toContain(key.title);
      expect(html).toContain(key.fingerprint + " · " + (key.writable ? repository.deploy_key_writable : repository.deploy_key_read_only));
    }
  });
}

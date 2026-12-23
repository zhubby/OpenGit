// [INPUT]: mdBook 内置的 Elasticlunr 索引和搜索栏。
// [OUTPUT]: 中文及中英混合查询的章节摘要，支持粘贴、输入法选词和清空后重查。
// [POS]: 复用原有键盘导航、结果链接和高亮，纯英文沿用默认查询。
// [PROTOCOL]: Update this header on change, then check AGENTS.md
(() => {
    const bar = document.querySelector('input[name="searchbar"]');
    if (!bar || !window.elasticlunr) return;
    bar.placeholder = "搜索手册";
    bar.setAttribute("aria-label", "搜索手册");

    // mdBook 只在 keyup 时搜索。粘贴、触屏输入和选词结束时也要触发查询。
    const list = document.querySelector('ul[id$="searchresults"]');
    const panel = list.closest(".searchresults-outer");
    let savedRows;
    function refresh() {
        // mdBook 清空结果时仍记得上次查询，重新输入同一词时不会再渲染。
        const empty = !bar.value.trim();
        if (empty && !panel.classList.contains("hidden")) {
            savedRows = Array.from(list.children);
        }
        bar.dispatchEvent(new Event("keyup"));
        if (!empty && savedRows) {
            if (panel.classList.contains("hidden")) {
                list.replaceChildren(...savedRows);
                panel.classList.remove("hidden");
            }
            savedRows = null;
        }
    }
    bar.addEventListener("input", event => {
        if (!event.isComposing) refresh();
    });
    bar.addEventListener("compositionend", refresh);
    bar.addEventListener("keydown", event => {
        if (event.isComposing) event.stopPropagation();
    });

    // 默认英文分词器会丢弃汉字。直接在同一份索引保存的标题和正文中匹配。
    const original = elasticlunr.Index.prototype.search;
    elasticlunr.Index.prototype.search = function (query, options) {
        if (typeof query !== "string" || !/\p{Script=Han}/u.test(query)) {
            return original.call(this, query, options);
        }

        const terms = query.toLowerCase().trim().split(/\s+/);
        const results = [];
        for (const [ref, doc] of Object.entries(this.documentStore.docs)) {
            const title = doc.title.toLowerCase();
            const body = doc.body.toLowerCase();
            if (!terms.every(term => title.includes(term) || body.includes(term))) continue;

            const score = terms.reduce((sum, term) =>
                sum + (title === term ? 4 : title.includes(term) ? 2 : 0), 0);
            const hit = body.indexOf(terms.find(term => body.includes(term)) ?? "");
            const start = Math.max(0, hit - 32);
            const excerpt = (start ? "…" : "") + doc.body.slice(start, start + 120);
            results.push({ref, score, doc: {...doc, body: excerpt}});
        }
        return results.sort((a, b) => b.score - a.score);
    };
})();

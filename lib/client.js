// SPDX-License-Identifier: LicenseRef-MITNC-1.0
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
//
// dsh-session-purge — client side.
//
// A settings page section that lists archived sessions, reveals one session's
// log directory in the OS file manager, and permanently deletes them through
// the host's `/dsh-session-purge` HTTP routes.
//
// Only archived sessions are ever shown here, so the UI itself cannot target a
// non-archived session; the host double-checks before deleting.

const NS = "dsh-session-purge";
const ROUTE = "/dsh-session-purge";

const zh = {
  "nav": "归档会话清理",
  "title": "彻底删除已归档会话",
  "desc": "这里列出所有已归档的会话。可以打开它的日志目录，或永久删除（日志与缓存一并移除，不可恢复）。未归档的会话不会出现在这里，也无法被删除。",
  "empty": "当前没有已归档的会话。",
  "delete": "彻底删除",
  "deleting": "删除中…",
  "reveal": "打开目录",
  "revealing": "打开中…",
  "revealAll": "打开全部记录目录",
  "confirm": "确定要彻底删除会话「{name}」吗？日志与缓存将被永久移除，此操作不可恢复。",
  "confirmMany": "确定要彻底删除选中的 {count} 个会话吗？不可恢复。",
  "done": "已删除：{name}",
  "doneMany": "已删除 {ok} 个会话{failed}",
  "failed": "删除失败",
  "failedList": "读取归档列表失败",
  "size": "大小",
  "id": "会话 ID",
  "selectAll": "全选",
  "clear": "清空",
  "selected": "已选 {n} 个",
  "deleteSelected": "删除选中",
  "live": "内存中",
  "refreshed": "刷新"
};

const en = {
  "nav": "Purge archived",
  "title": "Permanently delete archived sessions",
  "desc": "Every archived session is listed here. Reveal its log directory, or delete it forever (log and cache are removed with no way back). Non-archived sessions never appear here and cannot be deleted.",
  "empty": "No archived sessions right now.",
  "delete": "Delete forever",
  "deleting": "Deleting…",
  "reveal": "Open folder",
  "revealing": "Opening…",
  "revealAll": "Open sessions folder",
  "confirm": "Permanently delete session “{name}”? Its log and cache will be removed and cannot be recovered.",
  "confirmMany": "Permanently delete the {count} selected sessions? This cannot be undone.",
  "done": "Deleted: {name}",
  "doneMany": "Deleted {ok} session(s){failed}",
  "failed": "Delete failed",
  "failedList": "Failed to load archived sessions",
  "size": "Size",
  "id": "Session id",
  "selectAll": "Select all",
  "clear": "Clear",
  "selected": "{n} selected",
  "deleteSelected": "Delete selected",
  "live": "in memory",
  "refreshed": "Refresh"
};

function makeFactory() {
  return (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    const react = require("react");
    const { useState, useEffect, useCallback, useMemo } = react;
    const { jsx: h } = require("react/jsx-runtime");

    function formatBytes(n) {
      if (!Number.isFinite(n) || n <= 0) return "—";
      if (n < 1024) return n + " B";
      if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
      if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + " MB";
      return (n / 1024 / 1024 / 1024).toFixed(2) + " GB";
    }

    function makeT() {
      const lang = (typeof navigator !== "undefined" && navigator.language) || "";
      const table = lang.toLowerCase().startsWith("zh") ? zh : en;
      return (key, vars) => {
        const template = table[key] ?? zh[key] ?? key;
        if (!vars) return template;
        return Object.entries(vars).reduce((s, [k, v]) => s.replaceAll("{" + k + "}", String(v)), template);
      };
    }

    function PurgeSection() {
      const [items, setItems] = useState(null);
      const [error, setError] = useState(null);
      const [busy, setBusy] = useState(null);
      const [revealing, setRevealing] = useState(null);
      const [notice, setNotice] = useState(null);
      const [chosen, setChosen] = useState(() => new Set());
      const [t] = useState(makeT);

      const refresh = useCallback(async () => {
        setError(null);
        try {
          const res = await fetch(ROUTE + "/archived", { cache: "no-store", credentials: "same-origin" });
          if (!res.ok) throw new Error("HTTP " + res.status);
          const data = await res.json();
          const list = Array.isArray(data.items) ? data.items : [];
          setItems(list);
          // Drop selections whose rows disappeared.
          setChosen((prev) => {
            const next = new Set();
            for (const id of prev) if (list.some((r) => r.sessionId === id)) next.add(id);
            return next;
          });
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
          setItems([]);
        }
      }, []);

      useEffect(() => { refresh(); }, [refresh]);

      const reveal = useCallback(async (sessionId) => {
        setRevealing(sessionId ?? "");
        setNotice(null);
        try {
          const res = await fetch(ROUTE + "/reveal", {
            method: "POST",
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ sessionId: sessionId ?? "" })
          });
          const data = await res.json().catch(() => ({ ok: false }));
          if (!res.ok || data.ok !== true) throw new Error(data.error || ("HTTP " + res.status));
          setNotice({ kind: "ok", text: "已打开：" + (data.result?.revealed || "") });
        } catch (e) {
          setNotice({ kind: "err", text: "打开失败：" + (e instanceof Error ? e.message : String(e)) });
        } finally {
          setRevealing(null);
        }
      }, []);

      const del = useCallback(async (item) => {
        if (!window.confirm(t("confirm", { name: item.title || item.sessionId }))) return;
        setBusy(item.sessionId);
        setNotice(null);
        try {
          const res = await fetch(ROUTE + "/delete", {
            method: "POST",
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ sessionId: item.sessionId })
          });
          const data = await res.json().catch(() => ({ ok: false, error: "HTTP " + res.status }));
          if (!res.ok || data.ok !== true) throw new Error(data.error || ("HTTP " + res.status));
          setNotice({ kind: "ok", text: t("done", { name: item.title || item.sessionId }) });
          await refresh();
        } catch (e) {
          setNotice({ kind: "err", text: t("failed") + "：" + (e instanceof Error ? e.message : String(e)) });
        } finally {
          setBusy(null);
        }
      }, [refresh, t]);

      const delMany = useCallback(async () => {
        const ids = [...chosen];
        if (ids.length === 0) return;
        if (!window.confirm(t("confirmMany", { count: ids.length }))) return;
        setBusy("__many__");
        setNotice(null);
        try {
          const res = await fetch(ROUTE + "/delete-many", {
            method: "POST",
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ sessionIds: ids })
          });
          const data = await res.json().catch(() => ({ ok: false, results: [] }));
          const results = Array.isArray(data.results) ? data.results : [];
          const ok = results.filter((r) => r.deleted).length;
          const bad = results.length - ok;
          setNotice({
            kind: bad === 0 ? "ok" : "err",
            text: t("doneMany", { ok, failed: bad > 0 ? `，${bad} 个失败` : "" })
          });
          setChosen(new Set());
          await refresh();
        } catch (e) {
          setNotice({ kind: "err", text: t("failed") + "：" + (e instanceof Error ? e.message : String(e)) });
        } finally {
          setBusy(null);
        }
      }, [chosen, refresh, t]);

      const toggle = useCallback((id) => {
        setChosen((prev) => {
          const next = new Set(prev);
          if (next.has(id)) next.delete(id); else next.add(id);
          return next;
        });
      }, []);

      const allIds = useMemo(() => (items || []).map((i) => i.sessionId), [items]);
      const allChosen = allIds.length > 0 && allIds.every((id) => chosen.has(id));

      const style = {
        root: { display: "flex", flexDirection: "column", gap: 12, padding: "4px 0" },
        bar: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" },
        hint: { fontSize: 12, opacity: 0.65, lineHeight: 1.5, margin: 0 },
        list: { display: "flex", flexDirection: "column", gap: 8 },
        row: { display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", border: "1px solid rgba(128,128,128,.25)", borderRadius: 8, flexWrap: "wrap" },
        grow: { flex: "1 1 240px", minWidth: 0 },
        title: { fontSize: 13, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
        meta: { fontSize: 11, opacity: 0.6, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", marginTop: 2 },
        btn: { cursor: "pointer", borderRadius: 6, border: "1px solid rgba(220,80,80,.5)", background: "transparent", color: "rgb(220,80,80)", padding: "6px 12px", fontSize: 12 },
        btnGhost: { cursor: "pointer", borderRadius: 6, border: "1px solid rgba(128,128,128,.35)", background: "transparent", color: "inherit", padding: "6px 12px", fontSize: 12 },
        btnDisabled: { cursor: "default", opacity: 0.5, borderRadius: 6, border: "1px solid rgba(128,128,128,.3)", background: "transparent", color: "inherit", padding: "6px 12px", fontSize: 12 },
        noticeOk: { color: "rgb(30,160,90)", fontSize: 12, wordBreak: "break-all" },
        noticeErr: { color: "rgb(220,80,80)", fontSize: 12, wordBreak: "break-all" },
        tag: { fontSize: 10, padding: "1px 6px", borderRadius: 4, border: "1px solid rgba(200,150,40,.5)", color: "rgb(200,150,40)", marginLeft: 6 }
      };

      const rows = (items || []).map((item) =>
        h("div", { key: item.sessionId, style: style.row, children: [
          h("input", {
            key: "chk",
            type: "checkbox",
            checked: chosen.has(item.sessionId),
            onChange: () => toggle(item.sessionId),
            disabled: busy !== null
          }),
          h("div", { key: "grow", style: style.grow, children: [
            h("div", { key: "t", style: style.title, children: [
              item.title || item.sessionId,
              item.live ? h("span", { key: "live", style: style.tag, children: t("live") }) : null
            ] }),
            h("div", { key: "m", style: style.meta, children:
              (item.cwd ? item.cwd + "  ·  " : "") + t("size") + " " + formatBytes(item.sizeBytes) + "  ·  " + item.sessionId
            })
          ] }),
          h("button", {
            key: "reveal",
            type: "button",
            style: busy !== null || revealing !== null ? style.btnDisabled : style.btnGhost,
            disabled: busy !== null || revealing !== null,
            onClick: () => reveal(item.sessionId),
            children: revealing === item.sessionId ? t("revealing") : t("reveal")
          }),
          h("button", {
            key: "del",
            type: "button",
            style: busy !== null ? style.btnDisabled : style.btn,
            disabled: busy !== null,
            onClick: () => del(item),
            children: busy === item.sessionId ? t("deleting") : t("delete")
          })
        ] })
      );

      const body = items === null
        ? h("div", { children: "…" })
        : items.length === 0
          ? h("div", { style: { opacity: 0.7, fontSize: 13 }, children: t("empty") })
          : h("div", { style: style.list, children: rows });

      return h("div", { style: style.root, className: "dsh-purge-root", children: [
        h("div", { key: "bar", style: style.bar, children: [
          h("div", { key: "head", style: { minWidth: 0, flex: "1 1 320px" }, children: [
            h("div", { key: "title", style: { fontSize: 15, fontWeight: 700 }, children: t("title") }),
            h("p", { key: "desc", style: style.hint, children: t("desc") })
          ] })
        ] }),
        h("div", { key: "tools", style: { display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }, children: [
          h("button", { key: "refresh", type: "button", style: style.btnGhost, onClick: refresh, disabled: busy !== null, children: t("refreshed") }),
          h("button", { key: "revealAll", type: "button", style: style.btnGhost, onClick: () => reveal(""), disabled: busy !== null || revealing !== null, children: t("revealAll") }),
          (items && items.length > 0) ? h("button", {
            key: "all",
            type: "button",
            style: style.btnGhost,
            onClick: () => setChosen(allChosen ? new Set() : new Set(allIds)),
            disabled: busy !== null,
            children: allChosen ? t("clear") : t("selectAll")
          }) : null,
          chosen.size > 0 ? h("span", { key: "cnt", style: { fontSize: 12, opacity: 0.8 }, children: t("selected", { n: chosen.size }) }) : null,
          chosen.size > 0 ? h("button", {
            key: "delMany",
            type: "button",
            style: busy !== null ? style.btnDisabled : style.btn,
            onClick: delMany,
            disabled: busy !== null,
            children: busy === "__many__" ? t("deleting") : t("deleteSelected")
          }) : null
        ] }),
        notice ? h("div", { key: "notice", style: notice.kind === "ok" ? style.noticeOk : style.noticeErr, children: notice.text }) : null,
        error ? h("div", { key: "error", style: style.noticeErr, children: t("failedList") + "：" + error }) : null,
        h("div", { key: "body", children: body })
      ] });
    }

    const inject = ["slots", "locale"];

    function apply(ctx) {
      ctx.effect(() => {
        try {
          ctx.locale.register(NS, { zh, en });
        } catch {
          /* locale optional */
        }
        return () => {};
      }, "dsh-session-purge: dictionaries");

      ctx.slots.inject("settings.section", () => ctx.slots.register({
        name: "settings.section",
        id: "dsh-session-purge",
        order: 40,
        label: () => "归档会话清理",
        inject: () => ({})
      }, PurgeSection));
    }

    module.exports = { apply, inject, name: "dsh-session-purge" };
    return module.exports;
  };
}

window.__ModuleLoader__.load({
  id: "dsh-session-purge",
  factory: makeFactory()
});

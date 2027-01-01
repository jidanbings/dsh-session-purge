// SPDX-License-Identifier: LicenseRef-MITNC-1.0
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
//
// dsh-session-purge — host side.
//
// A "彻底删除已归档会话" capability that DSH itself does not ship:
//   * lists archived sessions with their on-disk size and location,
//   * reveals one session's log directory in the OS file manager,
//   * permanently deletes archived sessions (log + projection cache + archive entry),
//   * refuses to touch any session that is not archived.
//
// Two correctness notes this file exists to get right:
//
// 1. DELETION IS ONLINE. A long-running DSH keeps every session it has opened
//    in the in-memory `ctx.sessions` store, and the GUI list prefers that live
//    store over persistence (`ApiSessionList.list` reads `ctx.sessions.get(id)`
//    first). Deleting only the files therefore left a ghost row that looked
//    "stuck" until a restart. We republish the removal through the same
//    `api-session/removed` event the GUI already listens to, so the row
//    disappears immediately.
//
// 2. THE ARCHIVE GUARD IS THE SAFETY RULE. Only ids present in the durable
//    archive set may be destroyed, and a running agent's session is refused
//    outright.
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { rm, readdir, readFile, stat } from "node:fs/promises";
import { spawn } from "node:child_process";

const name = "dsh-session-purge";
const inject = ["webServer", "workspaceRegistry", "sessionPersistence", "storageDomain"];

/**
 * Resolve the DSH home directory without importing @deepseek-ai/dsh-home-paths.
 *
 * The host plugin keeps its imports to Node built-ins only: DSH renamed a core
 * package (`dsh-session` → `dsh-session-store`) between releases, and a static
 * import of an internal package would make the plugin fail to load on such a
 * rename. Precedence mirrors the official helper: $DSH_HOME (when non-blank),
 * otherwise ~/.dsh, with `~` / `~/` / `~\` expanded against the OS home.
 */
function resolveDshHome() {
  const fromEnv = process.env.DSH_HOME;
  const configured = typeof fromEnv === "string" && fromEnv.trim().length > 0 ? fromEnv : join(homedir(), ".dsh");
  let expanded = configured;
  if (expanded === "~") expanded = homedir();
  else if (expanded.startsWith("~/") || expanded.startsWith("~\\")) expanded = join(homedir(), expanded.slice(2));
  return resolve(expanded);
}

// ---- path encoding, mirrored from @deepseek-ai/dsh-session-persistence-jsonl ----
// The jsonl backend groups each session log under
//   <root>/<projectKey(cwd)>/<encodeSegment(id)>/session.v4.jsonl.zstd
// These two pure encoders are reimplemented here so the deletion/reveal paths
// can locate the directory without depending on an unexported helper.

/** Encode an arbitrary JS string as one safe path segment (same as jsonl backend). */
function encodeSegment(raw) {
  if (raw.length === 0) throw new Error("cannot encode an empty path segment");
  if (raw === ".") return "~002E";
  if (raw === "..") return "~002E~002E";
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    const ch = String.fromCharCode(code);
    if (ch !== "~" && /^[A-Za-z0-9._-]$/.test(ch)) out += ch;
    else out += "~" + code.toString(16).toUpperCase().padStart(4, "0");
  }
  return out;
}

/** Build the readable project-directory key for a cwd (same as jsonl backend). */
function projectKey(cwd) {
  if (cwd.length === 0) throw new Error("cannot encode an empty project path");
  let readable = "";
  let separatorRun = false;
  for (let i = 0; i < cwd.length; i++) {
    const code = cwd.charCodeAt(i);
    const ch = String.fromCharCode(code);
    if (ch === "/" || ch === "\\" || ch === ":") {
      if (!separatorRun) readable += "-";
      separatorRun = true;
    } else if (ch !== "~" && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch;
      separatorRun = false;
    } else {
      readable += "~" + code.toString(16).toUpperCase().padStart(4, "0");
      separatorRun = false;
    }
  }
  return `--${(readable.replace(/^-+/, "") || "root").slice(0, 251)}--`;
}

function projectDir(root, cwd) {
  return cwd === undefined ? join(root, "_no-cwd") : join(root, projectKey(cwd));
}

function sessionDir(root, cwd, id) {
  return join(projectDir(root, cwd), encodeSegment(id));
}

// ---------------------------------------------------------------------------

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store"
  });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  await new Promise((resolve, reject) => {
    req.on("end", resolve);
    req.on("error", reject);
  });
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Open one directory in the OS file manager.
 *
 * Windows uses Explorer (`%SystemRoot%\explorer.exe`), macOS uses `open`, and
 * Linux uses `xdg-open` with a `gio open` fallback for minimal desktop installs.
 * The path is passed as its own argv entry and never through a shell, so a
 * directory name with spaces or quotes cannot be reinterpreted as a command.
 *
 * Returns a promise that settles when the launcher process has actually
 * spawned, or rejects with a readable error when it cannot (for example in a
 * headless Linux session with no desktop opener installed). The `error` event
 * is listened for on every platform: an unhandled error event from `spawn`
 * would crash the host process.
 */
function revealInFileManager(target) {
  const attempts =
    process.platform === "win32"
      ? [{
          command: process.env.SystemRoot ? join(process.env.SystemRoot, "explorer.exe") : "explorer.exe",
          args: [target]
        }]
      : process.platform === "darwin"
        ? [{ command: "open", args: [target] }]
        : [
            { command: "xdg-open", args: [target] },
            { command: "gio", args: ["open", target] }
          ];

  const run = (attempt) =>
    new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(attempt.command, attempt.args, { detached: true, stdio: "ignore" });
      } catch (error) {
        reject(error);
        return;
      }
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        if (error) {
          reject(error);
        } else {
          try {
            child.unref();
          } catch {
            /* already gone — nothing to release */
          }
          resolve();
        }
      };
      child.once("spawn", () => finish(undefined));
      child.once("error", (error) => finish(error));
    });

  const tryFrom = (index, lastError) => {
    const attempt = attempts[index];
    if (attempt === undefined) {
      return Promise.reject(lastError ?? new Error("no file manager launcher available"));
    }
    return run(attempt).catch((error) => tryFrom(index + 1, error));
  };

  return tryFrom(0, undefined);
}

function apply(ctx) {
  const dshHome = resolveDshHome();
  const sessionsRoot = join(dshHome, "sessions");
  const projCacheRoot = join(dshHome, "storages", "session_projcache", "sessions");

  // ---- durable, already-open domain handles --------------------------------
  const workspaceDomain = () => ctx.storageDomain.get("workspace");
  const projcacheDomain = () => ctx.storageDomain.get("session_projcache");

  const archivedIds = () => workspaceDomain().global.get().archivedSessionIds.map(String);

  // Persisted session header lookup by id (cold sessions only).
  async function headerOf(sessionId) {
    try {
      return await ctx.sessionPersistence.stat(sessionId);
    } catch {
      return undefined;
    }
  }

  async function sizeOfDir(dir) {
    try {
      const entries = await readdir(dir, { withFileTypes: true });
      let total = 0;
      for (const entry of entries) {
        if (entry.isFile()) {
          try {
            const st = await stat(join(dir, entry.name));
            total += st.size;
          } catch {
            /* raced deletion — ignore */
          }
        }
      }
      return total;
    } catch {
      return 0;
    }
  }

  // Best-effort title read from the per-record projection-cache document.
  async function titleOf(sessionId) {
    try {
      const raw = await readFile(join(projCacheRoot, `${encodeSegment(sessionId)}.json`), "utf8");
      const doc = JSON.parse(raw);
      const val = doc?.record?.rows?.title?.val;
      return typeof val === "string" && val.length > 0 ? val : String(sessionId);
    } catch {
      return String(sessionId);
    }
  }

  /** Whether this id still has a live session object in the in-memory store. */
  function isLive(sessionId) {
    return ctx.get("sessions")?.get(sessionId) !== undefined;
  }

  async function archivedEntry(sessionId) {
    const statResult = await headerOf(sessionId);
    if (statResult === undefined) return undefined;
    const header = statResult.header;
    const dir = sessionDir(sessionsRoot, header.cwd, sessionId);
    const sizeBytes = await sizeOfDir(dir);
    return {
      sessionId,
      title: await titleOf(sessionId),
      cwd: header.cwd,
      createdAt: header.createdAt,
      sizeBytes,
      dir,
      live: isLive(sessionId),
      hasProjcache: projcacheDomain()?.table("sessions")?.get(sessionId) !== undefined
    };
  }

  async function listArchived() {
    const entries = [];
    for (const id of archivedIds()) {
      const entry = await archivedEntry(id);
      if (entry !== undefined) entries.push(entry);
    }
    entries.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
    return entries;
  }

  /**
   * Tell the GUI to drop one session row right now.
   *
   * `api-session/removed` is the event the shipped session controller already
   * listens to — it emits it from `session/disposed`, and the client list treats
   * it as authoritative. Publishing it directly is what makes an online delete
   * disappear without a restart.
   *
   * The archive-set change is NOT re-emitted here: `ws.global.set()` already
   * emits its own `domain/changed`, and a second synthetic frame would make the
   * workspace feed see the same order twice.
   */
  function evictFromUi(sessionId) {
    try {
      ctx.emit("api-session/removed", sessionId);
    } catch (error) {
      ctx.logger.warn(`dsh-session-purge: could not publish removal for ${sessionId}`, error);
    }
  }

  /**
   * The one deletion entry point. Guard first, then destroy.
   * Returns a plain summary; throws an Error whose message is user-facing.
   */
  async function purgeArchived(sessionId) {
    if (typeof sessionId !== "string" || sessionId.length === 0) {
      throw new Error("缺少会话 ID");
    }

    // 1. Archive guard — the core safety rule.
    if (!archivedIds().includes(sessionId)) {
      throw new Error(`会话 ${sessionId} 未归档，禁止删除（只有已归档会话可被彻底删除）`);
    }

    // 2. Live-agent guard: refuse only when an agent is actually running.
    //    A merely-attached-but-idle session is safe to purge; we evict its row
    //    below instead of demanding a restart.
    const agents = ctx.get("agents");
    const agent = agents?.get?.(sessionId);
    if (agent !== undefined && agent.status === "running") {
      throw new Error(`会话 ${sessionId} 正在运行，请先让它停止再删除`);
    }

    // 3. Resolve the stored header so we can locate its log directory.
    const statResult = await headerOf(sessionId);
    if (statResult === undefined) {
      throw new Error(`会话 ${sessionId} 的存储记录不存在，无法定位日志`);
    }
    const header = statResult.header;

    // 4. Delete the session log directory and its projection-cache record.
    const dir = sessionDir(sessionsRoot, header.cwd, sessionId);
    await rm(dir, { recursive: true, force: true });

    const pcTable = projcacheDomain()?.table("sessions");
    if (pcTable?.get(sessionId) !== undefined) {
      await pcTable.delete(sessionId);
    } else {
      // Fallback: the per-record file may exist even if the in-memory table
      // does not (e.g. the cache was not opened for this session yet).
      await rm(join(projCacheRoot, `${encodeSegment(sessionId)}.json`), { force: true });
    }

    // 5. Remove the archive entry and any workspace accounting for the id.
    const ws = workspaceDomain();
    const state = ws.global.get();
    const nextArchived = state.archivedSessionIds.filter((id) => String(id) !== sessionId);
    // Rebuild the global without `pendingMutation`: `DomainImpl.global.set`
    // persists the value verbatim, and the spec models the marker as an
    // OPTIONAL key, so an explicit `undefined` must not be carried into it.
    const nextState = {
      initialized: state.initialized,
      workspaceIds: state.workspaceIds,
      archivedSessionIds: nextArchived
    };
    await ws.global.set(nextState);

    // Keep the registry's in-memory snapshot in step with the domain write so a
    // later archive operation cannot resurrect the deleted id from a stale cache.
    try {
      const registry = ctx.workspaceRegistry;
      if (registry.state !== undefined) {
        registry.state = { ...registry.state, archivedSessionIds: nextArchived };
      }
    } catch {
      /* best-effort; the durable domain write above is authoritative */
    }

    const workspaces = ws.table("workspaces");
    for (const [wid, record] of [...workspaces.entries()]) {
      if (record.sessionIds.some((id) => String(id) === sessionId)) {
        await workspaces.update(wid, (r) => ({
          ...r,
          sessionIds: r.sessionIds.filter((id) => String(id) !== sessionId)
        }));
      }
    }

    // 6. Drop the row from every connected GUI immediately.
    evictFromUi(sessionId);

    return { sessionId, deleted: true, wasLive: isLive(sessionId) };
  }

  /** Reveal one archived session's log directory (or the root when id is empty). */
  async function revealSession(sessionId) {
    if (typeof sessionId !== "string" || sessionId.length === 0) {
      await revealInFileManager(sessionsRoot);
      return { revealed: sessionsRoot };
    }
    if (!archivedIds().includes(sessionId)) {
      throw new Error(`会话 ${sessionId} 未归档，只能打开已归档会话的目录`);
    }
    const statResult = await headerOf(sessionId);
    if (statResult === undefined) {
      throw new Error(`会话 ${sessionId} 的存储记录不存在，无法定位目录`);
    }
    const dir = sessionDir(sessionsRoot, statResult.header.cwd, sessionId);
    await revealInFileManager(dir);
    return { revealed: dir };
  }

  // ---- HTTP surface for the client settings page ---------------------------
  ctx.effect(() => ctx.webServer.register({
    kind: "prefix",
    path: "/dsh-session-purge",
    handler: async (req, res) => {
      try {
        const pathname = new URL(req.url ?? "/", "http://x").pathname;
        const sub = pathname.slice("/dsh-session-purge".length).replace(/^\/+/, "");

        if (sub === "archived" && (req.method === "GET" || req.method === "HEAD")) {
          sendJson(res, 200, { items: await listArchived() });
          return;
        }

        if (sub === "reveal" && req.method === "POST") {
          let payload;
          try {
            payload = JSON.parse((await readBody(req)) || "{}");
          } catch {
            sendJson(res, 400, { ok: false, error: "请求体不是合法 JSON" });
            return;
          }
          try {
            const result = await revealSession(payload.sessionId ?? "");
            sendJson(res, 200, { ok: true, result });
          } catch (error) {
            sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }

        if (sub === "delete" && req.method === "POST") {
          let payload;
          try {
            payload = JSON.parse((await readBody(req)) || "{}");
          } catch {
            sendJson(res, 400, { ok: false, error: "请求体不是合法 JSON" });
            return;
          }
          try {
            const result = await purgeArchived(payload.sessionId);
            sendJson(res, 200, { ok: true, result });
          } catch (error) {
            sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }

        if (sub === "delete-many" && req.method === "POST") {
          let payload;
          try {
            payload = JSON.parse((await readBody(req)) || "{}");
          } catch {
            sendJson(res, 400, { ok: false, error: "请求体不是合法 JSON" });
            return;
          }
          const ids = Array.isArray(payload.sessionIds) ? payload.sessionIds : [];
          const results = [];
          for (const id of ids) {
            try {
              results.push(await purgeArchived(id));
            } catch (error) {
              results.push({ sessionId: id, deleted: false, error: error instanceof Error ? error.message : String(error) });
            }
          }
          sendJson(res, 200, { ok: true, results });
          return;
        }

        sendJson(res, 404, { ok: false, error: "unknown route" });
      } catch (error) {
        ctx.logger.warn("dsh-session-purge: route failure", error);
        sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }), "dsh-session-purge: http routes");

  // ---- slash commands for quick use from the composer ----------------------
  // Optional: the command plane is a nice-to-have. If a future DSH drops or
  // renames the `commands` service, the settings page and HTTP routes must
  // keep working, so the command is registered through a child plugin gate
  // instead of listing `commands` as a hard dependency of this plugin.
  ctx.inject(["commands"], (commandCtx) => {
    commandCtx.effect(() => commandCtx.commands.register({
      name: "purge-archived",
      description: "彻底删除已归档会话（/purge-archived 查看列表；/purge-archived <会话id> 删除指定会话；/purge-archived open <会话id> 打开目录）",
      input: { hint: "[会话 id] 或 open [会话 id]（留空列出已归档会话）" },
      handler: async ({ rawInput }) => {
        const arg = rawInput.trim();

        if (!arg) {
          const entries = await listArchived();
          if (entries.length === 0) return { kind: "success", text: "当前没有已归档的会话。" };
          const lines = entries.map((e) =>
            `${e.sessionId}  ${e.title}  (${(e.sizeBytes / 1024).toFixed(0)} KB)${e.live ? "  [内存中]" : ""}`
          );
          return { kind: "success", text: "已归档会话：\n" + lines.join("\n") };
        }

        if (arg === "open" || arg.startsWith("open ")) {
          const id = arg.slice(4).trim();
          try {
            const { revealed } = await revealSession(id);
            return { kind: "success", text: `已在资源管理器中打开：${revealed}` };
          } catch (error) {
            return { kind: "error", text: error instanceof Error ? error.message : String(error) };
          }
        }

        try {
          const result = await purgeArchived(arg);
          return { kind: "success", text: `已彻底删除归档会话 ${result.sessionId}` };
        } catch (error) {
          return { kind: "error", text: error instanceof Error ? error.message : String(error) };
        }
      }
    }), "dsh-session-purge: /purge-archived command");
  });
}

export { name, inject, apply };

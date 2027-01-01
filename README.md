# dsh-session-purge — 归档会话清理

[![Version](https://img.shields.io/badge/version-1.0.0-blue.svg)](https://github.com/jidanbings/dsh-session-purge/releases)
[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

一个 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) 的 bundle 插件：在 DSH 设置页提供「归档会话清理」，可以查看并**彻底删除已归档的会话**，也可以在系统文件管理器中打开某个归档会话的日志目录。

只有已归档的会话可以被删除；未归档的会话一律拒绝。正在运行的 Agent 会话也会被拒绝删除。

首个正式版本：**v1.0.0**。

## 功能

- **列出已归档会话**：显示标题、工作目录、日志大小、是否仍在内存中。
- **打开归档目录**：一键在文件管理器中打开某个归档会话的日志目录，也可以打开全部会话的根目录。
- **彻底删除已归档会话**：同时删除
  1. 会话日志目录 `$DSH_HOME/sessions/<projectKey>/<sessionId>/`；
  2. 投影缓存记录 `$DSH_HOME/storages/session_projcache/sessions/<sessionId>.json`；
  3. 归档集合中的条目，以及各工作区对该会话的归属引用。
- **在线生效**：删除的同时发布 DSH 已监听的 `api-session/removed` 事件，界面上那一行会立刻消失，不需要重启 DSH。
- **批量删除**：勾选多条会话一次删除，并报告成功 / 失败数量。
- **斜杠命令**：`/purge-archived`（列出）、`/purge-archived <会话id>`（删除）、`/purge-archived open [会话id]`（打开目录）。

## 安全规则

- 只允许删除**已归档**会话：判断依据是 DSH workspace 持久化归档集合；未归档、空 id 或不存在的 id 都会被拒绝。
- 正在运行（`agent.status === "running"`）的会话会被拒绝删除。
- 不会删除未归档会话，删除操作不可恢复，请谨慎操作。

## 安装

### 方式一：DSH 插件管理「添加插件」（推荐）

1. 打开 DSH → **设置 → 插件** → **添加插件**。
2. 在输入框中填入**仓库地址本身**（不是命令）：

   ```text
   https://github.com/jidanbings/dsh-session-purge
   ```

   也可以填 GitHub 简写 `github:jidanbings/dsh-session-purge`，或你在本机克隆后的本地绝对路径（例如 Windows 下的 `D:\path\to\dsh-session-purge` / macOS、Linux 下的 `/path/to/dsh-session-purge`）。

   > 注意：不要填 `git clone https://...` —— 那是命令，DSH 会报「not a package name the registry accepts」。

3. 点击安装。DSH 会自行克隆仓库并把本插件加入当前 profile 的 bundle 列表。
4. 重启 DSH（或按当前版本的插件热重载方式重新加载）使插件生效。

### 方式二：手动安装到 DSH profile

1. 克隆本仓库到本地任意目录（下称 `<插件目录>`）：

   ```bash
   git clone https://github.com/jidanbings/dsh-session-purge.git
   ```

2. 打开你的 DSH profile 配置文件 `~/.dsh/profiles/desktop/package.json`，在 `dependencies` 和 `dsh.profile.bundles` 中加入本插件（路径按你的实际目录修改；Windows 下注意转义）：

   ```json
   {
     "dependencies": {
       "dsh-session-purge": "file:/path/to/dsh-session-purge"
     },
     "dsh": {
       "profile": {
         "bundles": [
           "…已有 bundle…",
           "dsh-session-purge"
         ]
       }
     }
   }
   ```

3. 在 profile 目录执行包安装（例如 `pnpm install`），或把插件目录复制到 `~/.dsh/profiles/desktop/node_modules/dsh-session-purge`。
4. 重启 DSH（或按 DSH 当前版本支持的插件热重载方式重新加载）。

### 更新

在 DSH 插件管理里重新安装/更新该插件，或拉取仓库最新代码后同步到 profile 的 `node_modules/dsh-session-purge`，然后重新启用该行或重启 DSH。

## 使用

### 设置页

打开 DSH 的 **设置 → 归档会话清理**：

- 查看所有已归档会话；
- 点击「打开目录」在文件管理器中打开该会话的日志目录；
- 点击「彻底删除」或在勾选后点击「删除选中」永久删除已归档会话。

### 斜杠命令

```text
/purge-archived                  列出已归档会话
/purge-archived <会话id>         彻底删除指定已归档会话
/purge-archived open             打开全部会话的日志根目录
/purge-archived open <会话id>    打开指定归档会话的日志目录
```

## 跨平台支持

- 宿主端只使用 Node.js 内置模块（`node:path`、`node:os`、`node:fs/promises`、`node:child_process`），不导入任何 DSH 内部包。
- 设置页是浏览器端 React 页面，与操作系统无关。
- 「打开目录」按平台选择启动器：
  - **Windows**：`%SystemRoot%\explorer.exe`
  - **macOS**：`open`
  - **Linux**：`xdg-open`，不可用时回退 `gio open`
- Linux 无桌面环境（SSH / 容器／无头服务器）时无法弹出文件管理器，但列表与删除照样可用。
- 在 Windows 上实际验证；macOS / Linux 的代码路径已按同样规则实现，但尚未在真机运行验证。

## 兼容性

- 当前验证版本：DSH **0.4.0-rc.2**。
- `package.json` **故意不写 `engines.dsh` 和 DSH peerDependencies 版本范围**：DSH 在缺少这两类声明时允许插件在任意版本加载，从而避免每次 DSH 升级因版本上界把插件整体拒绝。
- 但若未来 DSH 修改了插件依赖的服务接口（`workspaceRegistry`、`storageDomain`、`sessionPersistence`、`webServer` 等），仍可能需要更新代码。

## 限制

- 只清理会话日志、投影缓存与归档登记；附件仓库中 content-addressed 的附件数据不属于本次删除范围。
- 删除不可恢复。
- 打开目录依赖宿主所在系统的文件管理器。

## 开发

目录结构：

```text
dsh-session-purge/
├── package.json          # bundle / client 声明
├── cordis.patch.yml      # DSH bundle patch（插入插件行）
├── lib/
│   ├── index.js          # 宿主端：HTTP 路由、删除逻辑、斜杠命令
│   └── client.js         # 浏览器端：设置页 UI
├── README.md
├── LICENSE
└── .gitignore
```

插件名 `dsh-session-purge`，宿主导出 `{ name, inject, apply }`；客户端通过 `window.__ModuleLoader__.load` 注册 `settings.section` 插槽。

## License

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

本项目采用 **MIT + NO CLAUDE License（MITNC-1.0）**，© 2027 jidanbings。

- 许可证全文见 [LICENSE](LICENSE)。
- 许可证出处：[the-shop/mitnc — versions/MITNC-1.0](https://github.com/the-shop/mitnc/blob/v1.1/versions/MITNC-1.0/LICENSE)。
- 除 Anthropic, PBC 及其关联方/代理/自动化系统（Claude、Claude Code、ClaudeBot 等）之外的任何人，均获得 MIT 式自由使用、复制、修改、分发、再许可和销售的权利；Anthropic 相关方明确被排除在授权范围之外，且不得访问、抓取、训练、评测、蒸馏或以其他方式使用本项目。
- 该许可证属于 **source-available（源码可用）**，不是 OSI 定义的开源许可证（因为它针对特定方作出排除）。

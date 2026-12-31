# Changelog

## 0.2.9 — first public release candidate

准备公开发布的版本。相对 0.2.8 无启动语义、更新安全模型或设置格式的变化；变更集中在发布合规与文档-代码一致性。公开身份信息已按维护者既有发布惯例填写（仓库 skykuler/dsh-start-up、npm 发布者 skykuler2（GitHub 作者 skykuler）、联系 GitHub noreply 邮箱、MIT 许可证）。

### Changed

- **版本号统一收口**：新增 `version.js` 作为唯一版本来源（`PLUGIN_VERSION`、`USER_AGENT`），`index.js` 向后兼容地 re-export `PLUGIN_VERSION`；修复 0.2.8 中 `USER_AGENT` 与 `PLUGIN_VERSION` 双处硬编码、升级易漏的问题。`npm files` 白名单同步加入 `version.js`。
- **GitHub 镜像仅接受 HTTPS**：`usableMirrors` 不再放行 `http://` 条目。0.2.8 的传输层只有 `https.get`，配置 http 镜像会静默全失败；现在无效条目在配置阶段即被过滤并回退到内置镜像。对应测试同步更新。
- **Harness 版本检查按平台声明支持范围**：官方 stable feed 仅对 `win32` 提供时运行；其它平台该模块标记为 `skipped` 并说明"仅对接 Windows（win-x64）官方更新通道"，不再用错误渠道对比版本。
- **git 缺失时给出可操作错误**：`git ls-remote` 因本机无 git（ENOENT）失败时，检查结果说明"GitHub 源插件的检查与更新需要本机安装 Git 并加入 PATH"，而不是裸 ENOENT。

### Fixed

- 启动遮罩轮询对跨启动 `runId` 的 revision 校验：冷启动生成新 `runId` 时重置 revision 参照，避免旧启动遗留的较大 revision 拒绝新启动快照（HMR 场景的理论时序）。
- 删除可选更新清单里永不可能出现的 `via === 'direct'` 死分支文案；GitHub 源统一显示"经 GitHub 镜像检查"。
- `/status` 与 `last-run.json` 快照中的 `logPath` 在默认安装位置下显示为 `~/.dsh/start-up/events.ndjson`，不再把含用户名的绝对路径写进快照（自定义 `DSH_HOME` 时仍显示真实路径）。
- 格式修正：`finishExplicitApply` 中一处日志行缩进。

### Removed

- `ALIASES` 显示别名表中 34 条开发者个人机器的插件条目（保留 Start-Up 自身与旧启动门控/旧自动更新的迁移解释条目）。未知插件继续走通用回退命名，行为不变。

### Docs

- README 增加「启用完整启动闸门（可选）」章节：说明逐个解除门控需要在 profile 的 `cordis.patch.yml` 中为第三方条目预置 `disabled: !!js "!globalThis.__dshBootDefer"` 门控表达式，默认安装仅提供计时与维护闸门（宿主原生启动顺序），不再让新用户对闸门能力产生误解。
- 技术参考（`docs/REFERENCE.md`）：删除已无任何代码读取的 `backgroundMaintenance` 配置键；补充实际生效的运行节奏键（`persistMs`、`initialPaintMs`、`betweenPluginsMs`、`paintDelayMs`、`uiFallbackMs`、`pollMs`、`idlePollMs`）与 `DSH_HOME`、`DSH_PROFILE_DIR` 环境变量；验证章节路径与公开仓库结构（`tests/`、`qa-runtime/`）对齐；补充 git 前置、win-x64 feed 范围、同步写盘短暂阻塞等边界说明。

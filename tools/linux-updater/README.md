# JSBSim Linux x86-64 便携版升级

在仓库根目录操作。上位机由 `run-jve.sh` 启动。原始 Tauri Debian 包、源码开发版和未接入更新器的旧版保持原来的启动方式。Linux Beta 安装包通过启动器接入更新服务。

## Linux Beta 公网发布

Beta 客户端通过 `https://jsbsim-update.jsbsim-editor-jve.workers.dev` 读取签名索引。Worker 使用私有 KV 存放 8 MiB 分块，只对持有访问令牌的客户端提供当前版本及增量包。客户端优先使用环境中的 HTTPS 代理，未配置时支持 GNOME 手动设置的本机 HTTPS 代理。

首次安装使用 Beta Debian 包。首次运行后，用户目录为 `${XDG_DATA_HOME:-$HOME/.local/share}/jsbsim-visual-editor-beta`。通过受控渠道单独配置只读下载令牌，存放在该目录的 `access.token`，权限 0600。也可在首次运行前将其放在 `${XDG_CONFIG_HOME:-$HOME/.config}/jsbsim-visual-editor-beta/access.token`。安装包包含公钥，私钥和令牌不得打包。原有普通 Debian 包需要先安装一次 Beta 包才能接收后续增量更新。

从 Tauri 原始包提取 `usr/bin/jsbsim-visual-editor` 和 `usr/lib/JSBSim Visual Editor/builtin-simulation` 到干净的版本目录。使用下文的 `release.py publish` 准备本地签名发布目录，渠道设为 `beta`，每次使用更大的构建号。命令中的 `PUB` 是该渠道的公钥文件。保持发布串行，避免两个发布机同时更新索引。

```sh
U=tools/linux-updater
cargo build --release --manifest-path "$U/Cargo.toml"
python3 "$U/package_beta_deb.py" "$TAURI_DEB" "$BETA_DEB" --build "$BUILD" \
  --api https://jsbsim-update.jsbsim-editor-jve.workers.dev --public-key "$PUB"
# 仅在 Worker 代码或绑定改变时重新部署，保留 JVE_UPDATE_TOKEN
wrangler deploy --config "$U/wrangler.kv.toml" --keep-vars
python3 "$U/publish_kv.py" "$FEED" --channel beta --public-key "$PUB"
```

发布工具验证签名，上传并回读每个分块，最后更新索引。各节点同步可能需要一段时间。通过客户端 `jve-updater check` 核对版本，先用保留的旧安装目录验证下载及下次启动，再交付安装包。KV 仅适合当前小规模 Beta，发布前检查账户配额及历史分块占用。R2 可用后可切换到下文的私有桶方案。

### Cloudflare Pages 入口

客户端网络无法直连 `workers.dev` 时，可以从同一 Cloudflare 账户的 Pages 入口访问更新。Pages 使用服务绑定调用现有的 `jsbsim-update` Worker，两个地址读取同一份签名索引及增量包。访问令牌和下载鉴权由 Worker 管理。

首次部署时，用具备 Pages 写入权限的 Wrangler 登录后，在仓库根目录运行：

```sh
wrangler pages project create jsbsim-editor-jve-update --production-branch main --force
cd tools/linux-updater/pages
wrangler pages deploy ./public --branch main
```

从目标客户端确认 `https://jsbsim-editor-jve-update.pages.dev/v1/beta/linux-x86_64.json` 在无凭据时返回 HTTP 401。然后将该客户端 `config.json` 的 `api` 设为 `https://jsbsim-editor-jve-update.pages.dev`，运行 `jve-updater check` 验证签名索引。已有渠道、公钥和访问令牌适用于这个地址。如果客户端的 IPv6 连接反复中断，可使用支持 `ipv4Only` 的更新器，并在该客户端的 `config.json` 中设置 `"ipv4Only": true`。此设置仅影响更新请求。

## 使用与恢复

- 启动约 4 秒后检查版本，之后每 6 小时检查。可在“工具 → 检查更新”中关闭自动检查。“稍后提醒”对同一构建暂停自动弹窗 24 小时。离线运行不依赖更新服务。
- 用户确认“下载更新”后才请求补丁。自动检查只取签名索引。更新器校验 Ed25519 签名、渠道、平台、有效期、递增构建号和内容摘要，优先使用匹配的差分包，基准丢失、补丁损坏或还原失败时回退全量。网络中断后可再次下载续传。
- 全量和差分共享目标文件清单。普通文件按 SHA-256 去重，ZIP 中的条目名是摘要。大文件可使用 Zstd 二进制差分。先写普通文件，最后写相对链接，校验目标目录、文件权限、摘要和链接。每次使用独立目录，禁止把工程、用户配置、私钥、凭证或日志作为发布输入。
- 下载后保持当前进程运行。用户正常保存工作、结束会话并退出，下次启动才激活。更新器不会自动关闭窗口、断开设备或刷写固件。启动器通过安装目录的独占锁串行运行。上位机、用户资料和外部自定义程序分开保存。
- 激活前重新检查目标目录。启动器先记录失败时使用的旧版本，再用临时配置做隐藏 WebView 自检，此进程仅开放就绪命令，不初始化仿真、MCP 或飞控。内置仿真存在时检查清单和引擎能力。自检超时 45 秒，或界面未确认就退出、确认后 2 秒内崩溃，均恢复上一版并抑制失败构建。正常会话永不由更新器强杀。若正式窗口卡住且没有确认，正常结束该进程后才能回退。通过启动检查后的长期运行故障不自动回滚。
- `state.json` 存放当前、前一版、待激活、失败和最近见过的发布信息。文件通过原子替换提交。版本目录保留在 `versions/<build>/`，目前不自动删除历史目录。首版的启动器及公钥更新需要重新安装引导包。不要直接运行版本目录里的主程序。
- `./jve-updater status` 查看状态，`./jve-updater check` 验证并查看更新。显式运维操作 `./jve-updater stage 202` 与点击“下载更新”等价。不要手工改写状态或复用已发布的构建号。

## 构建与本机验证

客户端需要 WebKitGTK 4.1、系统 CA 证书、`/usr/bin/curl`、OpenSSL 3 和 zstd 1.5.5 或兼容版本。构建更新器需要 Rust 1.89 及以上。发布机需要 Python 3.11 及以上和 requirements.txt 中的依赖。测试仅需 cryptography，不需要云账号。

```bash
U=tools/linux-updater
cargo build --release --locked --manifest-path "$U/Cargo.toml"
python3 "$U/test_update.py"
# 安装 boto3 后，可用模拟凭据离线验证 SDK 生成的临时地址
python3 "$U/test_r2.py"
```

集成回归可执行 `python3 tools/linux-updater/test_desktop.py dist/release-201 dist/release-202 /tmp/jve-evidence`。输入两个实际版本目录和一个尚未创建的截图目录。两个版本都要含更新界面和内置仿真资源。脚本使用独立的 Xvfb、D-Bus 会话和临时签名密钥，自动点击升级，随后只在临时副本中注入能力不匹配的故障。测试主机需有 Xvfb、xauth、dbus-run-session、libXtst、Pillow 和中文语言环境。

打包输入需为干净、可独立运行的便携版目录。顶层至少有可执行文件 `jsbsim-visual-editor`，可选 `builtin-simulation/`、`jsbsim_realtime/` 和 `px4/`。沿用项目现有 Tauri 构建方法。示例展示主程序和内置仿真资源的组合，有额外工作区依赖的发行版需要一并放入对应目录。

```bash
node_modules/.bin/tauri build --no-bundle --config '{"version":"1.0.1"}'
mkdir -p dist/release-202
cp src-tauri/target/release/jsbsim-visual-editor dist/release-202/
cp -a src-tauri/resources/builtin-simulation dist/release-202/
```

示例假设已保留支持本更新协议的旧构建 `dist/release-201`。密钥在发布机上一次生成，保管在仓库和发布目录之外。完整目录由发布机生成后再交付给客户，客户只持有公钥。

```bash
U=tools/linux-updater
mkdir -p -m 700 "$HOME/.local/share/jve-signing"
KEY="$HOME/.local/share/jve-signing/test.pem"
python3 "$U/release.py" keygen "$KEY"
python3 "$U/release.py" install --key "$KEY" --source dist/release-201 \
    --version 1.0.0 --build 201 --api http://127.0.0.1:8765 --output dist/test-client
python3 "$U/release.py" publish --key "$KEY" --source dist/release-202 \
    --version 1.0.1 --build 202 --base 201=dist/release-201 \
    --notes "改进内置仿真启动检查" --output dist/test-feed
python3 "$U/server.py" dist/test-feed --local-test
```

从另一终端运行 `dist/test-client/run-jve.sh`。可重复传入 `--base 构建号=原始目录` 为多个版本生成直达补丁。默认渠道为 stable，也可对 install 和 publish 同时指定 `--channel beta`。清单默认有效期 30 天，可用 `--days` 设置。更新内容或续期请使用更大的构建号。

## 免自购域名部署

Worker 在 `workers.dev` 提供原有升级接口，并通过绑定从私有 R2 桶流式读取更新包。发布完成后，发布机可以离线。Linux 便携版继续使用相同的签名格式、鉴权令牌和回滚机制。`workers.dev` 适合测试及非关键业务。

1. 在一个 Cloudflare 账号中启用 Workers 和 R2。在 Workers 的账号设置中注册 `workers.dev` 子域名。创建 Standard 桶 `jsbsim-update-releases`，保持公开访问关闭。若要使用其他桶名，同时修改 [wrangler.toml](wrangler.toml) 和发布环境的 `R2_BUCKET`。
2. 在发布机登录 Wrangler，执行 `wrangler deploy --config tools/linux-updater/wrangler.toml`，再通过 `wrangler secret put JVE_UPDATE_TOKEN --config tools/linux-updater/wrangler.toml` 设置至少 32 字节的随机 URL 安全令牌。将部署输出的 HTTPS 地址传给 `release.py install --api`。测试安装使用 `--channel beta`，授权客户端单独配置 `access.token`，权限 0600。
3. 发布机通过密钥管理器或私有环境文件加载 `R2_ACCOUNT_ID`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY` 和 `R2_BUCKET`。R2 令牌仅授权该桶的对象读写。Worker 通过绑定访问 R2，发布凭据和签名私钥只保存在发布机。
4. 按上面的打包示例执行 `release.py publish`，增加 `--worker-r2 --channel beta`。工具先上传和回读校验更新包，再以条件写入切换 R2 中的 `jve/beta.json`，并更新本地清单。并发发布导致条件失败时，重新读取远端版本后再决定构建号。保留现有安装使用的签名私钥，或给新测试安装配置对应的公钥。

客户端只连接 Worker 的 HTTPS 地址，同一个请求令牌用于获取清单及下载。一次下载中断后，客户端使用 HTTP Range 继续传输。

## 自有域名和 Tunnel 部署

1. 设置专用私有 R2 桶，关闭公开读。发布机使用有读写权限的 R2 令牌，更新服务使用独立的只读令牌。通过密钥管理器或服务环境文件分别提供 `R2_ACCOUNT_ID`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`、`R2_BUCKET`。禁止将这些值写进程序、Git 或客户端安装包。
2. 正式环境另建离线签名密钥。首次 install 指定正式公钥对应的签名密钥和 `--api https://updates.example.com`，将示例域名替换为固定的 Tunnel 域名。每次 publish 增加 `--r2`。工具上传内容寻址的对象，回读校验后再原子发布通道 JSON。若发布机和源站分开，向源站仅传送签名的 `stable.json` 或 `beta.json`，以临时文件再改名的方式切换，确保服务用户可读。不要上传签名私钥。
3. 源站配置一个至少 32 字节的随机 URL 安全令牌 `JVE_UPDATE_TOKEN`，通过受控渠道给授权客户端单独配置根目录的 `access.token`，权限 0600。这是首版共用授权，生产按客户撤销授权需要独立身份管理。预签名 URL 临时有效 15 分钟。客户端只向自有 API 发送令牌，直接从 R2 HTTPS 域名下载数据。
4. 运行 `python3 tools/linux-updater/server.py /srv/jve-feed --port 8765`，监听 127.0.0.1。以 [cloudflared.example.yml](cloudflared.example.yml) 为模板，配置命名 Tunnel、凭证和域名路由，仅转发版本清单与下载票据。生产服务禁止使用 `--local-test`。版本和票据路径不要配置缓存，禁止转发仿真控制及文件管理接口。
5. 从真实客户端验证未授权请求被拒、签名索引合法、临时链接下载、断点续传、升级和失败恢复后再推广。首次上线建议先走 beta 渠道。

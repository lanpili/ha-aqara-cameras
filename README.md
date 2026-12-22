# Aqara Cameras for Home Assistant

[中文](#中文) · [日本語](#日本語) · [App guide](aqara_cameras/DOCS.md) · [CI](https://github.com/lanpili/ha-aqara-cameras/actions/workflows/verify.yml)

Select individual Aqara cameras and give each one an optional LAN IPv4 address. A camera stays off until you enable it. Renaming a camera, including a camera with a non-Latin name, does not change its local RTSP address.

**Experimental · Home Assistant OS · amd64 only.** This is an unofficial Home Assistant **app**, not a HACS integration. The web interface follows the browser language (English, Japanese or Chinese). It uses Aqara cloud authentication and discovery; the media bridge runs on the HA host. It is not an offline solution.

[Add this app repository to Home Assistant](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2Flanpili%2Fha-aqara-cameras)

1. In **Settings → Apps → App store → ⋮ → Repositories**, add `https://github.com/lanpili/ha-aqara-cameras`. Install **Aqara Cameras**. The first install builds locally and requires internet access.
2. In **Configuration**, set the account, region and MQTT broker. Start the app, then choose **Open Web UI**. Select a single camera first. Leave IP blank for P2P discovery, or enter a private IPv4 address reachable from HA. Select **Save and apply**.
3. Expand **Stream URL for HA on this host**. Copy the URL into the **Stream source** field of [Generic Camera](https://www.home-assistant.io/integrations/generic/) in Home Assistant. MQTT camera entities alone may only show snapshots. Check that playback advances.

| Device | What to expect |
| --- | --- |
| Camera E1 | An earlier local build was tested with video, audio and MQTT PTZ controls. The public build uses different stream addresses. |
| Doorbell Camera Hub G410 | Experimental. Discovery is not proof of live video. Off-site P2P can time out; keep working native RTSP streams. |
| Other models | Not verified. Capabilities vary by firmware, account and region. |

Do not run this and another bridge for the same devices at the same time. Changing selection restarts the shared worker, interrupting **all** its streams briefly. Deselecting a camera withdraws the matching MQTT discovery configurations recorded by this app. This can break automations; separate Generic Camera entries are not removed. See [configuration, privacy and troubleshooting](aqara_cameras/DOCS.md).

### Talkback (0.3.0)

For compatible cameras, enable **Talkback** per camera, save, wait for live video, then tap **Start talking**. Tap again to stop. The optional bundled HA Core receiver lets compatible Companion clients prefer native audio over HTTP or HTTPS; browser capture requires HTTPS. Install the matching Core files separately as described in the guide. This sends audio to the camera, not an audio player; listen through your existing video player. See the [guide](aqara_cameras/DOCS.md) for browser limitations and timeouts.

## 中文

支持对讲的摄像头可在管理页面单独开启「语音对讲」，保存并等待视频连接后点「开始说话」，再点一次结束。兼容的 HA App 优先使用原生麦克风，浏览器使用 HTTPS。原生接收模块随本应用打包，需按指南加载到 HA Core，不需要第二个语音应用。

适用于 **amd64 的 Home Assistant OS 应用**，不是 HACS 集成。进入「设置 → 应用 → 应用商店 → 右上角 ⋮ → 仓库」，添加 `https://github.com/lanpili/ha-aqara-cameras`，安装 **Aqara Cameras**。在「配置」填写 Aqara 账号、所属地区和 MQTT 信息，启动后点「打开 Web 界面」。新设备默认关闭，按需选择，IP 可留空或填写 HA 可达的局域网 IPv4。保存后展开「HA 本机视频地址」，复制到「通用摄像头」的视频流来源。需要云端登录；异地 P2P 不保证连接成功。修改选择会短暂中断所有已接入的视频。取消勾选会移除本应用登记的 MQTT 实体，可能影响自动化。独立 RTSP 不受影响。

## 日本語

対応カメラの「音声通話」をオンにして保存し、映像接続後に「話す」をタップします。もう一度タップすると終了します。対応する HA アプリでは内蔵マイク機能を優先し、ブラウザーでは HTTPS が必要です。同梱の受信モジュールを HA Core に導入してください。別の中継アプリは不要です。

**amd64 の Home Assistant OS 用アプリ**です。HACS 用ではありません。「設定 → アプリ → アプリストア → ⋮ → リポジトリ」で `https://github.com/lanpili/ha-aqara-cameras` を追加し、**Aqara Cameras** をインストールします。設定で Aqara アカウント、登録地域、MQTT 接続先を指定し、起動後に Web UI を開きます。カメラごとに有効にし、IP は空欄にするか、HA から到達できるプライベート IPv4 を指定してください。保存後、「HA 本体用の映像 URL」を Generic Camera のストリームソースに設定します。クラウド認証が必要です。遠隔地での P2P 接続は保証されません。設定の反映時に全映像が一時中断します。無効化すると本アプリが登録した MQTT エンティティが削除され、自動化に影響する場合があります。独立した RTSP 設定は残ります。

## Development and attribution

Run `node aqara_cameras/test.mjs`, `node --experimental-vm-modules tests/manager.mjs`, `node tests/privacy.mjs`, `node tests/ui.mjs` and `docker build -t aqara-cameras:test ./aqara_cameras`. CI checks the policies and UI, compiles the native bridge and checks the patches against the pinned upstream image. It does not authenticate to a real camera.

Based on [resonaura/aqara-g5pro-mqtt](https://github.com/resonaura/aqara-g5pro-mqtt/tree/737878c0b3bd153d29551995d366afd5d7885fe2), version 1.6.42, by Andrii Vynohradov. This repository adds a selection manager, stable mappings, a multilingual UI and build-time changes to device filtering and listener addresses. It is not affiliated with Aqara or Home Assistant. [MIT](LICENSE) · [Third-party notices](aqara_cameras/THIRD_PARTY_NOTICES).

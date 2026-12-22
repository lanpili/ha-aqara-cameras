# Aqara Cameras · Setup

Use **Configuration** for account settings. Use **Open Web UI** to pick cameras. The app expects the default Supervisor network and an accessible MQTT broker with discovery enabled in Home Assistant.

| Option | Meaning |
| --- | --- |
| `username`, `password` | Aqara Home account credentials. Enter these only in the local app configuration, never in GitHub. |
| `area` | Select the account region, not necessarily your current location. CN is the default. JP/KR share an endpoint, as do US/OTHER. |
| `mqtt_url` | Default `mqtt://core-mosquitto:1883` for the local Mosquitto app. Use a trusted broker. Prefer `mqtts://` on other networks. |
| `mqtt_user`, `mqtt_pass` | Use dedicated MQTT credentials. Restrict broker access: MQTT messages can include camera images, identifiers and control commands. |
| `poll_interval` | Poll interval in seconds, 1–300. |

**Selection.** New cameras are off by default. A blank IP enables automatic P2P discovery; an optional manual address must be private IPv4, not end in .0 or .255 and not be shared by enabled cameras. It does not bypass cloud authentication. Never enter an unrelated device’s address. Save edits before refreshing. A missing device retains its settings and may resume when it returns. If a selected stream is paused, check its MQTT P2P switch. When no cameras are selected the management page stays available, without a media worker.

**Account changes and outages.** The device list is scoped to your exact account name and region. Changing either starts a new list; previous selections are not migrated. If the app cannot refresh the device list, it pauses the media worker and retries. Streaming is not guaranteed during cloud outages. Keep existing native RTSP routes if you need independent playback.

**Removing cameras (0.1.1+).** After updating, let enabled devices publish discovery before deselecting them. Explicit deselection withdraws the retained MQTT discovery messages recorded by this installation for the same account and broker, if their contents still match. The app stores only topic names and fingerprints in its discovery log. The broker needs to allow subscribing and publishing to these exact discovery topics. Do not run competing publishers. Modified configurations, state topics, other integrations and independent RTSP entries are left alone. Previously disabled devices without a record are not automatically swept: verify ownership before removing older entries manually. Re-enabling a device republishes its entities; check any affected dashboard or automation references.

**Playback.** Copy the complete per-camera URL into Generic Camera on the same HA host. Loopback means the HA host, not your phone. Stable assignments are stored in `/data/cameras.json`; reinstalling without a backup may change them. There is no automatic migration from another bridge. Keep the old app stopped for rollback; stop this one before restarting the old one. If a stream is unavailable, check the account region, the MQTT broker, competing sessions and port conflicts. Verify moving video, not just an online switch or still image.

**Privacy and networking.** Host networking is used for P2P. The app is intended for trusted HA installations. Management binds to the Supervisor bridge on TCP 18737 and accepts Ingress from Supervisor only. Media endpoints use loopback (RTSP starting at 8660, HTTP 8580 and RTMP 1935). Local processes may access these streams without a separate password. Do not forward ports. Cameras may initiate outbound P2P traffic. The app stores options and device mappings locally; upstream state, frames and diagnostics may contain sensitive information. Protect backups and broker access. Never attach raw options, diagnostics, access URLs, snapshots or unredacted logs to an issue.

**中文**：地区选择账号注册地区。只在应用配置页输入密码；不要把密码、完整日志、截图、设备 ID 或视频地址发到 GitHub。多个摄像头共享媒体进程，修改后会一起重新连接。取消勾选会撤回本应用记录且内容仍匹配的 MQTT 发现配置。旧版本中已取消勾选的设备不会被批量清理。

**日本語**：アカウントの登録地域を選択してください。パスワードはアプリの設定画面にのみ入力し、ログ、映像、機器 ID、映像 URL を公開しないでください。設定を変更すると全カメラが再接続します。無効化すると、本アプリの記録と一致する MQTT 検出設定が削除されます。以前から無効の機器は一括削除しません。

## Microphone talkback (experimental)

1. Open the Web UI over HTTPS with a trusted certificate. Choose a camera, enable **Talkback**, and save. The switch is off by default, including on upgrades. It controls this app’s Ingress microphone relay, not the local upstream RTMP input. Deselecting a camera clears its opt-in.
2. Once video is connected, tap **Start talking** and grant microphone access. Tap **Stop talking** to release it. Switching off talkback does not interrupt video. Only one session can send audio at a time. Hiding the page, losing the source, disconnecting or reaching two minutes ends the session. No audio is stored by the relay.
3. Browser and embedded WebView microphone policies vary. Use a supported browser with microphone access allowed for Home Assistant. Incoming camera sound still comes from the existing video player. This does not add two-way audio to a Generic Camera entity. An encoder connection does not prove sound was emitted by a camera speaker. Test with someone on site. Hardware and firmware support vary.

The app authenticates through Supervisor Ingress. A short-lived single-use ticket binds each session to an opted-in live camera on the current worker. The relay converts PCM to 16 kHz mono AAC and uses only the worker’s loopback RTMP listener. No additional port, MQTT audio topic or separate service is required. Keep the host and other host-network apps trusted.

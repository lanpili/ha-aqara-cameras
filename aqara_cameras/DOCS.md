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

**Playback.** Copy the complete per-camera URL into Generic Camera on the same HA host. Loopback means the HA host, not your phone. Stable assignments are stored in `/data/cameras.json`; reinstalling without a backup may change them. There is no automatic migration from another bridge. Keep the old app stopped for rollback; stop this one before restarting the old one. If a stream is unavailable, check the account region, the MQTT broker, competing sessions and port conflicts. Verify moving video, not just an online switch or still image.

**Privacy and networking.** Host networking is used for P2P. The app is intended for trusted HA installations. Management binds to the Supervisor bridge on TCP 18737 and accepts Ingress from Supervisor only. Media endpoints use loopback (RTSP starting at 8660, HTTP 8580 and RTMP 1935). Local processes may access these streams without a separate password. Do not forward ports. Cameras may initiate outbound P2P traffic. The app stores options and device mappings locally; upstream state, frames and diagnostics may contain sensitive information. Protect backups and broker access. Never attach raw options, diagnostics, access URLs, snapshots or unredacted logs to an issue.

**中文**：地区选择账号注册地区。只在应用配置页输入密码；不要把密码、完整日志、截图、设备 ID 或视频地址发到 GitHub。多个摄像头共享媒体进程，修改后会一起重新连接。移除勾选不会自动删除已有实体。

**日本語**：アカウントの登録地域を選択してください。パスワードはアプリの設定画面にのみ入力し、ログ、映像、機器 ID、映像 URL を公開しないでください。設定を変更すると全カメラが再接続します。無効化しても既存のエンティティは削除されません。

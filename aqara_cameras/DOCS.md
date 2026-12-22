# Aqara Cameras · Setup

## 设备数据与中文实体（0.4.0）

应用配置 `entity_language` 可选 `auto`、`zh`、`en`。默认 `auto`：中国区使用中文，其他区域使用英文。仅改变 MQTT 默认显示名称，保留已有唯一标识和用户自定义名称。管理界面的语言设置独立。

仅对已选择的摄像头发布实际返回的只读数据，包括固件版本、电量、摄像头音量、温度报警与防拆设置、按铃推送及录像、休眠、指示灯、人脸和宠物相关设置。开关状态不等于报警事件。不会修改设备或自动发送手机通知。

按铃、人形、宠物、人脸、车辆和包裹事件按实际返回分别提供事件实体及上次时间，不发布识别内容。使用原有轮询；初次读数只建立基准。重复、过期或乱序记录不触发事件；同一轮询间隔内的多次动作可能合并。自动化请过滤不可用、未知、恢复状态。

## Read-only monitoring

Choose `entity_language: zh` or `en` to override the regional default. The original discovery identifiers are unchanged. The additional readings use the existing cloud poll. Event entities publish only a newer timestamp up to 60 seconds old, never a retained event. The first sample establishes a baseline. Repeated presses between polls can coalesce. No automatic notifications, face payloads or new device writes. Existing 0.3.0 audio clients do not need to be replaced for these readings.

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

1. For browser audio, open the Web UI over HTTPS with a trusted certificate. Choose a camera, enable **Talkback**, and save. The switch is off by default, including on upgrades. It controls this app’s Ingress microphone relay, not the local upstream RTMP input. Deselecting a camera clears its opt-in.
2. Once video is connected, tap **Start talking** and grant microphone access. Tap **Stop talking** to release it. Switching off talkback does not interrupt video. Only one session can send audio at a time. Hiding the page, losing the source, disconnecting or reaching two minutes ends the session. No audio is stored by the relay.
3. Browser and embedded WebView microphone policies vary. Use a supported browser with microphone access allowed for Home Assistant. Incoming camera sound still comes from the existing video player. This does not add two-way audio to a Generic Camera entity. An encoder connection does not prove sound was emitted by a camera speaker. Test with someone on site. Hardware and firmware support vary.

The app authenticates through Supervisor Ingress. A short-lived single-use ticket binds each session to an opted-in live camera on the current worker. The relay converts PCM to 16 kHz mono AAC and uses only the worker’s loopback RTMP listener. No additional port, MQTT audio topic or separate service is required. Keep the host and other host-network apps trusted.

## Companion microphone · 0.3.0 (experimental)

The Web UI now includes **Aqara Cameras · HA Core**, an optional receiver packaged with this app. It runs in HA Core, not another Supervisor app, and shares this app's camera list, opt-in switches, exclusive voice relay and codec. It cannot install itself: this app deliberately has no write access to your Home Assistant configuration. Updating the app does not update an already extracted Core component.

1. This receiver targets HAOS amd64, Core 2026.12.3 and the app installed from the official project repository (`c894fc29_aqara_cameras`), not local forks with a different app slug. An HA administrator and an iOS Companion App advertising `hasCameraMicrophoneStream` are required. Use HTTP only on a trusted LAN. Do not expose the unencrypted interface to the internet or forward ports. The native peer uses temporary WebRTC UDP sockets with no dedicated TURN service; NAT, client isolation or cellular networks can prevent a connection.
2. Back up your configuration. Extract **Aqara Cameras · HA Core** at your HA configuration root, keeping `custom_components/aqara_cameras/` and `www/aqara_cameras/talkback.js` intact. The latter is the exact same credential-free browser/native client used in the app, available to dashboard modules via `import '/local/aqara_cameras/talkback.js?v=0.3.0'`. For a source installation use the matching `native/custom_components/` tree and `voice/native.js` from this app, installing that JS at the indicated `www` location. Never put the Python files or settings in `www`. Install/update both together. Add the entry below to the existing `camera:` list (do not duplicate the key). Check configuration, restart **Core** and enable **Settings → System → Labs → Two-way audio**. The Labs switch affects the whole HA instance. A single hidden camera endpoint is for microphone signaling only. Never use it as a video source or export it to HomeKit.

```yaml
camera:
  - platform: aqara_cameras
    diagnostic: true
```

3. In the existing Aqara Cameras UI select a live camera, enable Talkback, save, then tap Start talking. When the HA frontend is accessible and advertises the native bridge it is preferred on both HTTP and HTTPS. Diagnostic native audio is encoded to a discard sink; the speaker should remain silent. **Diagnostic mode applies only to the native receiver.** The HTTPS browser path is still real talkback; avoid browser fallback during silent testing. A native start or permission prompt is not a successful encoding check.
4. Only after diagnostic success, change `diagnostic` to `false`, validate and restart Core to allow real native audio. Confirm direction, speaker volume and simultaneous listening on site. The switch on the camera still controls both audio paths. Keep HTTPS for browsers. External Bus support, iframe access and real device playback must be verified on each client.
5. To revert, remove only this platform entry, check configuration and restart Core. Remove the matching component directory only after it is no longer loaded. Remove the shared JS only after removing dashboard references. Restore the previous Labs setting if it was enabled solely for this feature.

**Privacy and operation:** the admin frontend arms a short-lived lease for one route, the same HA user's Companion session supplies a send-only audio offer, and the arming connection must confirm the matching session ID. No audio leaves the receiver for the app before that step. The worker rechecks the selected device, its permission and video status. A lost heartbeat, stop, departure, worker change, stream error or two-minute cap releases the session. Audio is not recorded. No cloud credentials belong in the receiver. If the HA frontend bridge or server component is missing, the browser still requires a secure context and its own microphone permission.

**Local development:** With Python 3.14 and Core 2026.12.3, install the Core camera, stream and hassio requirements plus the receiver's pinned manifest requirements. Run `PYTHONPATH=aqara_cameras/native python tests/native.py` and `node tests/native-ui.mjs`. These use synthetic streams and substitute endpoints, not a phone or household camera.

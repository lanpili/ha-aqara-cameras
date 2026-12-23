# 0.6.2

- Use the tested GHCR amd64 image instead of building on HAOS. Preserve the app slug, options and camera behavior. Keep a known-good backup before upgrading.

# 0.6.1

- Use sanitized camera-reported native RTSP endpoints. Add three G410 address sensors and move its RTSP switch to controls.
- Default three unverified legacy switches off in new acn017 registries. Keep existing events and E1 controls.

# 0.6.0

- Add an independent native RTSP switch for acn017. Preserve the diagnostic sensor and P2P controls.

- Add separate outdoor press volume, indoor chime volume and ring count for G410 acn017. Publish only confirmed readings, never optimistic command values.

# 0.5.0

- Save, overwrite, recall and delete named E1 positions. Expose saved coordinates for automations.

- Add an E1 acn007 coordinate text control with bounded paired writes and reported position feedback.

- Read-only extended G410 acn017 and E1 acn007 diagnostics, numeric recording and PTZ fields, and tamper timestamps and events. No additional device writes.

# 0.4.0

- Add capability-based read-only telemetry and separate doorbell and detection events with last-seen timestamps.
- Localize default MQTT entity names in Chinese or English. Track event discovery for scoped removal.

# 0.3.0

- Bundle an optional HA Core receiver and Companion microphone client. Native audio shares the opt-in controls and authenticated voice relay. Browser capture is still available over HTTPS.
- Ship the same native and browser microphone client for dashboards inside the receiver archive.
- Native diagnostic mode is the default. The app does not write to HA configuration or restart Core. See DOCS.md before enabling.
- 原生对讲接收模块随应用提供，首次需在 HA Core 中加载，默认仅诊断。
- アプリのマイク用の受信モジュールを同梱しました。初期設定は診断専用です。

# 0.2.0

- Add opt-in microphone talkback to each selected camera through the existing Ingress page. No separate relay app or new listening port is required.
- Toggle start/stop, one session at a time, with automatic cutoff on page hide, disconnection, lost video, or after two minutes. A voice-only settings change keeps video running. Existing selections and addresses are preserved; microphone access is off by default.
- 语音对讲默认关闭，按摄像头单独启用。点击开始，再次点击结束。
- カメラごとの音声通話に対応。初期設定はオフです。タップで開始・終了できます。

# 0.1.1

- Keep video running on discovery journal I/O errors. Retry pending fingerprints in memory and pause selection changes until storage recovers.
- Withdraw owned MQTT discovery when explicitly deselecting a camera, including the final one. Leave independent streams and replaced configurations intact.

# 0.1.0

- Initial experimental amd64 app. Per-camera selection, optional private IPv4, local RTSP URLs and a Chinese, Japanese and English management page.
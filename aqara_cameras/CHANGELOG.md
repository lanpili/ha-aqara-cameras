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
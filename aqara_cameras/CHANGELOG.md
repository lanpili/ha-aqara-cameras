# 0.1.1

- Keep video running on discovery journal I/O errors. Retry pending fingerprints in memory and pause selection changes until storage recovers.
- Withdraw owned MQTT discovery when explicitly deselecting a camera, including the final one. Leave independent streams and replaced configurations intact.

# 0.1.0

- Initial experimental amd64 app. Per-camera selection, optional private IPv4, local RTSP URLs and a Chinese, Japanese and English management page.
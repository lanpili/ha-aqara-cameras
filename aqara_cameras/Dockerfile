FROM ghcr.io/resonaura/aqara-g5pro-mqtt/amd64:1.6.42@sha256:78aef723fca10f0b10764d83c0a1942adaa1605b92e37a4fd247e197a5eeb734 AS build
WORKDIR /work
COPY native/custom_components/aqara_cameras/__init__.py native/custom_components/aqara_cameras/camera.py native/custom_components/aqara_cameras/ingress.py native/custom_components/aqara_cameras/manifest.json /work/native/custom_components/aqara_cameras/
COPY voice/native.js /work/native/www/aqara_cameras/talkback.js
RUN tar -czf /work/native-receiver.tar.gz -C /work/native custom_components/aqara_cameras/__init__.py custom_components/aqara_cameras/camera.py custom_components/aqara_cameras/ingress.py custom_components/aqara_cameras/manifest.json www/aqara_cameras/talkback.js
RUN curl -fsSL --max-time 40 --retry 1 https://codeload.github.com/resonaura/aqara-g5pro-mqtt/tar.gz/737878c0b3bd153d29551995d366afd5d7885fe2 -o source.tgz && printf '%s  %s\n' b1065a747c0b4c52285c6d24f3fc31eb697e1cb1105a57d791f451e02861f113 source.tgz | sha256sum -c - && mkdir source && tar xzf source.tgz --strip-components=1 -C source
RUN curl -fsSL --max-time 40 --retry 1 https://codeload.github.com/stephenberry/glaze/tar.gz/refs/tags/v4.4.2 -o glaze.tgz && printf '%s  %s\n' 5f9c8efe35491f90755ef7a9d392ddd2ac395fd2e005e3ca61b5daf54ebfc9de glaze.tgz | sha256sum -c - && mkdir glaze && tar xzf glaze.tgz --strip-components=1 -C glaze
WORKDIR /work/source/app/native
RUN node -e "const fs=require('fs'),p='src/rtsp/server.cpp',s=fs.readFileSync(p,'utf8'),a='address.sin_addr.s_addr = INADDR_ANY;';if(s.split(a).length!==2)throw Error();fs.writeFileSync(p,s.replace(a,'address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);'))"
RUN apt-get -o Acquire::Retries=1 -o Acquire::http::Timeout=25 update && apt-get -o Acquire::Retries=1 install -y --no-install-recommends g++ && g++ -std=c++23 -O1 -pthread -Isrc -I/work/glaze/include src/crypto/chacha20.cpp src/media/reassembler.cpp src/rtsp/server.cpp src/p2p/cipher.cpp src/p2p/client.cpp src/ipc/server.cpp src/session.cpp src/main.cpp -o /work/aqara-streamer
FROM ghcr.io/resonaura/aqara-g5pro-mqtt/amd64:1.6.42@sha256:78aef723fca10f0b10764d83c0a1942adaa1605b92e37a4fd247e197a5eeb734
WORKDIR /usr/src/app
COPY --from=build /work/aqara-streamer native/build/aqara-streamer
COPY LICENSE THIRD_PARTY_NOTICES ./
COPY voice/package.json voice/package-lock.json ./voice/
RUN cd voice && npm ci --omit=dev --ignore-scripts --no-fund --no-audit --fetch-retries=2 --fetch-timeout=30000
COPY --from=build /work/native-receiver.tar.gz ./
COPY voice/relay.mjs voice/test.mjs voice/native.js ./voice/
RUN node --check voice/native.js
RUN node --check voice/relay.mjs && timeout 30 node voice/test.mjs
COPY readings.mjs discovery-cleanup.mjs patch.cjs policy.mjs manager.mjs ui.html test.mjs ./
RUN node --check discovery-cleanup.mjs && node test.mjs && node patch.cjs && node --check manager.mjs && node --check dist/index.js && node --check dist/http-server.js && node --check dist/motion.js && node --check dist/rtmp.js
CMD ["node", "manager.mjs"]

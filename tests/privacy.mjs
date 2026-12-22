import assert from 'node:assert/strict';
import fs from 'node:fs';
const text = (n) => fs.readFileSync(new URL('../aqara_cameras/' + n, import.meta.url), 'utf8');
assert.doesNotMatch(text('policy.mjs'), /dev\.deviceName\s*===/);
assert.doesNotMatch(text('Dockerfile'), /\? INADDR_ANY/);
assert.match(text('Dockerfile'), /htonl\(INADDR_LOOPBACK\)/);
assert.doesNotMatch(text('manager.mjs'), /LEGACY_MOTION_ID/);
assert.doesNotMatch(text('patch.cjs'), /LEGACY_MOTION_ID/);
console.log('PASS: no name-based exceptions or LAN RTSP');

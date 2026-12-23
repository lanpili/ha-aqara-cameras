const fs = require('node:fs');
function rewrite(file, run) {
  let s = fs.readFileSync('dist/' + file + '.js', 'utf8');
  function sub(from, to, n = 1) {
    const count =
      typeof from === 'string' ? s.split(from).length - 1 : [...s.matchAll(from)].length;
    if (count !== n) throw Error(`Unexpected ${file}: ${from} x${count}`);
    s = s.replace(from, to);
  }
  run(sub);
  fs.writeFileSync('dist/' + file + '.js', s);
}
rewrite('index', (sub) => {
  sub(
    /try \{\s*const qualities = await getCameraStreamQualities\(device\.did\);\s*const best = pickMaxStreamQuality\(qualities\);\s*const nativeRtspUrl =[\s\S]*?(?=publishCameraDiscovery\(client, mqttDevice, p2pRtspUrl\);)/g,
    `await publishRTSPState(device.did,{device,mqttDevice});\n`,
  );
  sub(
    /async function publishRTSPState\(subjectId, cameraInfo\) \{[\s\S]*?(?=const pollingCameras = new Set\(\);)/g,
    `async function publishRTSPState(subjectId, cameraInfo) {
 const {device,mqttDevice}=cameraInfo;
 if(!subjectId||subjectId!==device.did)return;
 const policy=rowFor(subjectId);if(!policy?.enabled)return;
 let raw;
 try {
 const res=await queryAttrs(['rtsp_url'],subjectId);
 const matches=res.code===0&&Array.isArray(res.result)?res.result.filter(r=>r?.attr==='rtsp_url'&&r.subjectId===subjectId):[];
 if(matches.length===1)raw=matches[0].value;
 } catch {return;}
 if(!client.connected)return;
 const safe=readings.nativeAddresses(cameraInfo,policy.ip||device.ip,raw);
 for(const key of ['native_rtsp_stream','rtsp_stream']){
 const topic='homeassistant/sensor/'+mqttDevice.id+'/'+key+'/state';
 client.publish(topic,safe,{retain:true});
 }
}\n`,
  );
  sub(
    'await rtmpServer.start();',
    'await rtmpServer.start();sendIPC(process,{talkPort:rtmpServer.listenPort});',
  );
  sub(
    'const client = createMQTTClient();',
    `const client = createMQTTClient();
trackDiscovery(client,cameras,process.env.DISCOVERY_SCOPE);
const {createReadings,attributesFor,createPositionWriter,presetStore}=await import('../readings.mjs');
const {api:chimeApi}=await import('./aqara.js');
const isChime=t=>t.endsWith('/aq_outdoor_volume/set')||t.endsWith('/aq_indoor_volume/set')||t.endsWith('/aq_ring_count/set');
const presets=presetStore(process.env.POSITION_SCOPE);
const readings=createReadings(client,process.env.ENTITY_LANGUAGE,presets);
`,
  );
  sub(
    /client\.on\("message",\s*\(topic, msg\) => void executeCameraCommand\(topic, msg\)\.catch\(\(\) => \{\s*\}\)\);/g,
    `const sendPosition=createPositionWriter(writeAttr,presets,queryAttrs);
client.on("message", (topic,msg,packet)=>{
 if(topic.endsWith('/aq_native_rtsp/set')){
   void readings.sendRtsp(cameraData,topic,msg,packet,writeAttr).catch(()=>console.warn('Native RTSP command failed'));
   return;
 }
 if(isChime(topic)){
   void readings.sendChime(cameraData,topic,msg,packet,chimeApi,writeAttr).then(ok=>{if(ok===false)console.warn('Chime change not confirmed')}).catch(()=>console.warn('Chime command failed'));
   return;
 }
 if(topic.endsWith('/aq_position/set')||topic.includes('/aq_preset_')){
   if(client.connected)void sendPosition(cameraData,topic,msg,packet).catch(()=>console.warn('PTZ coordinate write failed'));
   return;
 }
 void executeCameraCommand(topic,msg).catch(()=>{});
});`,
  );
  sub(
    'async function executeCameraCommand(topic, msg) {',
    `async function executeCameraCommand(topic, msg) {
 if(isChime(topic)||topic.endsWith('/aq_native_rtsp/set'))return;
 if(topic.endsWith('/aq_position/set')||topic.includes('/aq_preset_'))return;`,
  );
  sub(
    'const events = await queryAttrs(EVENT_ATTRS, did);',
    `void readings.pollChime(cameraInfo,chimeApi).catch(()=>console.warn('Chime query failed'));
    const readingAttrs=attributesFor(cameraInfo.device.model,EVENT_ATTRS);
    const events = await queryAttrs(readingAttrs, did);
    if(events.code===0 && Array.isArray(events.result))readings.update(cameraInfo,events.result);`,
  );

  sub(
    'let cameras = await getCameras();',
    `const {select,keyOf}=await import('../policy.mjs');
const {trackDiscovery,sendIPC}=await import('../discovery-cleanup.mjs');
const optionsByKey=JSON.parse(process.env.CAMERA_POLICY);const rowFor=did=>optionsByKey.find(r=>r.key===keyOf(did));
const report=(did,status)=>sendIPC(process,{key:keyOf(did),status});
let cameras = select(optionsByKey,await getCameras());`,
  );
  sub(/\bcameras = await getCameras\(\);/g, 'cameras = select(optionsByKey,await getCameras());');
  sub(
    /const savedPortMap = readRTSPPortMap\(\);[\s\S]*?(?=const rtspPortEntries = new Map)/g,
    `const slugMap=Object.fromEntries(cameras.map(c=>[c.did,rowFor(c.did).slug]));
const rtspPorts=cameraData.map(c=>rowFor(c.device.did).port);\n`,
  );
  sub(
    'const initialSavedP2pState = await loadP2PState();',
    `const initialSavedP2pState=await loadP2PState();
 for(const cam of cameraData){const did=cam.device.did;if(!(did in initialSavedP2pState)||JSON.parse(process.env.FORCE_START||'[]').includes(keyOf(did))){initialSavedP2pState[did]=true;await saveP2PState(did,true)}else if(!initialSavedP2pState[did]) report(did,'paused')}`,
  );
  sub(
    'const savedP2pState = await loadP2PState();',
    `const savedP2pState=await loadP2PState();for(const c of cameraData){if(!(c.device.did in savedP2pState)||JSON.parse(process.env.FORCE_START||'[]').includes(keyOf(c.device.did)))savedP2pState[c.device.did]=true}`,
  );
  sub('cameraInfo.device.ip = ip;', `report(cameraInfo.device.did,'linked');`);
  sub(
    /if \(cameraInfo\.bridge\)\s*await cameraInfo\.bridge\.reconnect\(signal\);/g,
    `if(cameraInfo.bridge){cameraInfo.bridge.cameraIp=rowFor(did).ip||null;await cameraInfo.bridge.reconnect(signal)}`,
  );
  sub(
    'bridge.on("unhealthy", () => {',
    `bridge.on("unhealthy", () => {report(cameraInfo.device.did,'retry');`,
  );
  sub(
    'bridge.on("keyframe", (codec) => {',
    `bridge.on("keyframe", (codec) => {report(cameraInfo.device.did,'video');`,
  );
  sub(
    'if (cameraInfo.snapshotter !== snap)',
    `if(cameraInfo.snapshotter===snap)report(cameraInfo.device.did,'video');if (cameraInfo.snapshotter !== snap)`,
  );
  sub(
    'await saveP2PState(cameraInfo.device.did, false);',
    `await saveP2PState(cameraInfo.device.did, false);report(cameraInfo.device.did,'paused');`,
  );
  sub(
    'await saveP2PState(cameraInfo.device.did, true);',
    `await saveP2PState(cameraInfo.device.did, true);report(cameraInfo.device.did,'waiting');`,
  );
  sub(
    /client\.on\(\s*"connect",/g,
    `if(client.connected)sendIPC(process,{mqtt:true});client.on('connect',()=>sendIPC(process,{mqtt:true}));client.on('close',()=>sendIPC(process,{mqtt:false}));client.on("connect",`,
  );
});
rewrite('motion', (sub) => sub('unique_id: "motion"', `unique_id: mqttDevice.id+'_motion'`));
rewrite('http-server', (sub) =>
  sub('srv.listen(this.port, "0.0.0.0",', 'srv.listen(this.port, "127.0.0.1",'),
);
rewrite('rtmp', (sub) => {
  sub('this.server.listen(this.port);', `this.server.listen(this.port,'127.0.0.1');`);
  sub('this.server.listen(this.port, () => {', `this.server.listen(this.port,'127.0.0.1', () => {`);
});

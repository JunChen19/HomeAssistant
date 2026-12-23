'use strict';

// Use the same bundled files in the browser and the Android WebView. The
// previous server only supplied model and a category-level image key.
globalThis.deviceThumbnail = (() => {
 const xiaomi = new Map([
   ['chuangmi.camera.81ac1','xiaomi-c700'],
   ['midr.cateye.db400a','xiaomi-doorbell-4'],
   ['xiaomi.derh.13l','xiaomi-dehumidifier-13l'],
   ['dmaker.fan.p45','xiaomi-tower-fan-2'],
   ['miir.tv.ir01','xiaomi-tv-remote'],
   ['xiaomi.airc.h39h00','xiaomi-airc-h39h00'],
   ['xiaomi.heater.ma3','xiaomi-heater-ma3'],
   ['xiaomi.heater.ma8','xiaomi-heater-ma8'],
   ['zhimi.heater.ma6','zhimi-heater-ma6'],
   ['cuco.plug.v3','xiaomi-plug-3'],
   ['xiaomi.wifispeaker.oh2p','xiaomi-speaker-pro'],
 ]);
 const normalize = value => String(value ?? '').trim().toLowerCase().replace(/\s+/g,' ');

 function product(device) {
   const model = normalize(device.model);
   const id = normalize(device.modelId);
   switch (device.source) {
     case 'xiaomi_home': {
       // Some Xiaomi Home versions append the MIoT code in parentheses.
       const code = id || model.match(/[（(]([a-z0-9.]+)[)）]$/)?.[1] || model;
       return xiaomi.get(code);
     }
     case 'petkit': {
       // CTW3 alone is shared by multiple generations. Prefer the full model.
       const code = id && id !== 'ctw3' ? id : model.replace(/\s*\(ctw3\)$/,'');
       if (/^(?:ct-?w3[-_]100|p4116|(?:eversweet |智能饮水机 )?max ?2(?: \(cordless\)| cordless)?)$/.test(code)) return 'petkit-max-2';
       if (/^(?:p4115|(?:eversweet |智能饮水机 )max(?: \(cordless\)| cordless)?)$/.test(code)) return 'petkit-max';
       if (/^(?:d4-?sh-?2|yumshare dual[- ]hopper 2(?: with camera)?)$/.test(code)) return 'petkit-d4sh-2';
       if (/^(?:d4-?sh|p591|yumshare dual[- ]hopper(?: with camera)?|双子星)$/.test(code)) return 'petkit-d4sh';
       break;
     }
     case 'neakasa':
       // Neakasa exposes the product key as model, separate from the device ID.
       if (device.model === 'a1D5mAB8t2M' || /^(?:neakasa )?m1 ?(?:plus|\+)$/.test(model)) return 'neakasa-m1-plus';
       break;
     case 'roborock': {
       // Dock IDs (such as 17) can be shared across different product lines.
       const code = id.startsWith('roborock.') ? id : model;
       if (/^(?:roborock\.wm\.a141|z1)$/.test(code)) return 'roborock-z1';
       if (/^(?:roborock\.vacuum\.a134|p20 ?pro)( dock)?$/.test(code)) {
         return device.roborock?.kind === 'dock' || model.endsWith(' dock') ? 'roborock-p20-pro-dock' : 'roborock-p20-pro';
       }
       break;
     }
   }
 }

 return device => {
   const key = product(device);
   return key ? 'products/' + key + '.jpg' : 'mark.svg';
 };
})();

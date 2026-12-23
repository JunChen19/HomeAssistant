import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {discover} from '../discovery.mjs';
import '../public/device-thumbnail.js';

const products={
  xiaomi_home:{
    'chuangmi.camera.81ac1':'xiaomi-c700','midr.cateye.db400a':'xiaomi-doorbell-4',
    'xiaomi.derh.13l':'xiaomi-dehumidifier-13l','dmaker.fan.p45':'xiaomi-tower-fan-2',
    'miir.tv.ir01':'xiaomi-tv-remote','xiaomi.airc.h39h00':'xiaomi-airc-h39h00',
    'xiaomi.heater.ma3':'xiaomi-heater-ma3','xiaomi.heater.ma8':'xiaomi-heater-ma8',
    'zhimi.heater.ma6':'zhimi-heater-ma6','cuco.plug.v3':'xiaomi-plug-3',
    'xiaomi.wifispeaker.oh2p':'xiaomi-speaker-pro',
  },
  petkit:{
    'Eversweet Max 2 (Cordless)':'petkit-max-2','Eversweet Max Cordless':'petkit-max',
    D4SH:'petkit-d4sh','D4SH-2':'petkit-d4sh-2',
  },
  neakasa:{'M1 Plus':'neakasa-m1-plus'},
  roborock:{
    'roborock.vacuum.a134':'roborock-p20-pro','roborock.vacuum.a134 Dock':'roborock-p20-pro-dock',
    'roborock.wm.a141':'roborock-z1',
  },
};

test('each supported model resolves to a distinct bundled JPEG even with the legacy API',()=>{
  const files=new Set(),assets=new URL('../public/assets/',import.meta.url);
  for(const [source,models] of Object.entries(products)){
    for(const [model,key] of Object.entries(models)){
      const path=deviceThumbnail({source,model,name:'自定义名称',status:'offline',image:'generic'});
      assert.equal(path,'products/'+key+'.jpg');
      const jpg=readFileSync(new URL(path,assets));
      assert.equal(jpg.readUInt16BE(0),0xffd8);
      assert.equal(jpg.readUInt16BE(jpg.length-2),0xffd9);
      assert.ok(!files.has(path),path);
      files.add(path);
    }
  }
  assert.deepEqual([...files].sort(),readdirSync(new URL('products/',assets)).map(file=>'products/'+file).sort());
});

test('discovery keeps display models, code overrides, cloud-only products and old client image keys',()=>{
  const device=(id,source,model,model_id)=>({id,identifiers:[[source,id]],model,model_id,name:'演示设备'});
  const registry={entities:[],configEntries:[],areas:[],devices:[
    device('a','petkit','Eversweet Max 2 (Cordless)','CTW3'),
    device('b','petkit','双子星','D4SH2'),
    device('c','xiaomi_home','暖风机','xiaomi.heater.ma8'),
    device('d','xiaomi_home','温控设备'),
    device('e','roborock','roborock.vacuum.a134 Dock','17'),
    device('f','neakasa','a1D5mAB8t2M'),
  ],xiaomi:{state:'ok',devices:[
    {id:'d',model:'xiaomi.airc.h39h00'},{id:'g',model:'zhimi.heater.ma6',online:false},
  ]}};
  const {devices}=discover(registry,new Map());
  assert.equal(devices[0].model,'Eversweet Max 2 (Cordless)');
  assert.equal(devices[0].image,'fountain');
  assert.equal(devices[2].model,'暖风机');
  assert.equal(devices.at(-1).status,'offline');
  assert.deepEqual(devices.map(deviceThumbnail),[
    'petkit-max-2','petkit-d4sh-2','xiaomi-heater-ma8','xiaomi-airc-h39h00',
    'roborock-p20-pro-dock','neakasa-m1-plus','zhimi-heater-ma6',
  ].map(key=>'products/'+key+'.jpg'));
});

test('aliases stay within the brand and ambiguous models never borrow a photo from a name or category',()=>{
  assert.equal(deviceThumbnail({source:'xiaomi_home',model:'油汀 (XIAOMI.HEATER.MA3)'}),'products/xiaomi-heater-ma3.jpg');
  assert.equal(deviceThumbnail({source:'petkit',model:'智能饮水机 MAX2 (CTW3)'}),'products/petkit-max-2.jpg');
  assert.equal(deviceThumbnail({source:'roborock',model:'P20 Pro',roborock:{kind:'dock'}}),'products/roborock-p20-pro-dock.jpg');
  for(const [source,model] of [['petkit','CTW3'],['petkit','D4SH-3'],['petkit','Max 2 UVC'],
    ['roborock','17'],['roborock','roborock.vacuum.a1340'],['neakasa','M1'],['neakasa',''],
    ['xiaomi_home','xiaomi.heater.ma30'],['xiaomi_home','D4SH'],['xiaomi_home','../../asset'],['other','D4SH']]){
    assert.equal(deviceThumbnail({source,model,name:'MAX2',originalName:'D4SH',image:'feeder'}),'mark.svg',model);
  }
});

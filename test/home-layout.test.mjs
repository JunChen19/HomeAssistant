import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHomeLayout} from '../home-layout.mjs';
import {demoPlan} from '../scripts/home-scene/plan.mjs';
import '../public/device-thumbnail.js';
import '../public/device-summary.js';
import '../public/home-status.js';
import '../public/home-layout.js';

function setup(t){
 const db=new DatabaseSync(':memory:');
 db.exec(`PRAGMA foreign_keys=ON;
   CREATE TABLE users(id INTEGER PRIMARY KEY);
   INSERT INTO users VALUES (1),(2);
   CREATE TABLE devices(id INTEGER PRIMARY KEY,uid INTEGER);
   INSERT INTO devices VALUES(1,1),(2,2),(3,1),(4,1);`);
 const dir=mkdtempSync(join(tmpdir(),'layout-'));
 const file=join(dir,'plan.json'),plan=demoPlan();
 plan.blocked=[[3,1,4,2]];
 writeFileSync(file,JSON.stringify(plan));
 t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})});
 const devices=[{id:1},{id:3,hidden:true},{id:4,service:'cloud_session'}];
 const api=createHomeLayout(db,file,1);
 function save(revision,...changes){
   return api.save(1,{revision,changes},devices,(status,message)=>{throw Object.assign(Error(message),{status})});
 }
 return {api,db,plan,file,devices,save,read:()=>api.read(1,devices)};
}

test('layout is account-scoped, survives restart and rejects a conflicting editor',t=>{
 const {db,file,plan,devices,save,read,api}=setup(t);
 const {revision}=read(),position={device:1,x:1,z:1,y:.3,yaw:-Math.PI};
 assert.deepEqual(read().plan,plan);
 const saved=save(revision,position);
 assert.notEqual(saved.revision,revision);
 assert.deepEqual({...saved.positions[0]},position);
 assert.deepEqual(createHomeLayout(db,file,1).read(1,devices),saved);
 assert.throws(()=>save(revision,{device:1,reset:true}),{status:409});
 assert.deepEqual(api.read(2,[{id:2}]),{revision:'example-v1:0',positions:[],plan:null});
 assert.equal(api.read(1,[{id:1,hidden:true}]).positions.length,0);
 assert.equal(read().positions.length,1);
 assert.equal(save(saved.revision,{device:1,reset:true}).positions.length,0);
});

test('layout saves reject foreign, hidden, service, duplicate, malformed and off-floor changes atomically',t=>{
 const {save,read}=setup(t);
 const {revision}=read(),valid={device:1,x:1,z:1,y:0,yaw:0};
 for(const partial of [{device:2},{device:3},{device:4},{x:NaN},{x:'2'},{y:-1},{yaw:Infinity},{x:11},{x:3.4,z:1.2}]){
  assert.throws(()=>save(revision,{...valid,...partial}),{status:400});
 }
 assert.throws(()=>save(revision,valid,valid),{status:400});
 assert.throws(()=>save(revision,valid,{device:2,reset:true}),{status:400});
 assert.throws(()=>save(revision,null),{status:400});
 assert.equal(read().positions.length,0);
 assert.equal(read().revision,revision);
});

test('preset slots are stable by device, handle duplicates and respect the plan boundary',()=>{
 const plan=demoPlan();
 const rows=['washer','washer','unlisted','litter'].map((kind,i)=>({kind,id:'d'+i,device:i+1}));
 const positions=NestPlan.presets(plan,rows);
 assert.deepEqual(positions,NestPlan.presets(plan,rows.reverse()));
 assert.equal(positions.d0.x,plan.slots.washer[0]);
 assert.notEqual(positions.d0.x,positions.d1.x);
 assert.ok(Object.values(positions).every(p=>NestPlan.position(plan,p)));
 assert.equal(NestPlan.region(plan,positions.d3.x,positions.d3.z),4);
});

test('home shows hidden unresolved alerts once, omits services and clears working readouts on stale data',()=>{
 const snapshot={devices:[
  {id:1,status:'online',roborock:{kind:'vacuum',activity:'cleaning',progress:{value:'68',unit:'%'}}},
  {id:2,status:'online',hidden:true},{id:3,service:'cloud_session',status:'online'},
  {id:4,hidden:true}
 ],rules:[{device:2,active:1,label:'缺水',available:false}]};
 const rows=NestHome.rows(snapshot,false);
 assert.equal(rows.length,2);
 assert.equal(rows[0].flag,'on');
 assert.match(rows[0].state,/68/);
 assert.equal(rows[1].placeable,false);
 assert.equal(rows[1].flag,'warn');
 const stale=NestHome.rows(snapshot,true);
 assert.equal(stale[0].online,false);
 assert.equal(stale[0].state,'状态暂不可确认');
 assert.equal(stale[0].working,false);
 assert.equal(stale[0].extra,'');
 assert.match(stale[1].extra,/缺水.*待确认恢复/);
});

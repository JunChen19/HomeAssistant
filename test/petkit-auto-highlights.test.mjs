import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createPetkitAutoHighlights} from '../petkit-auto-highlights.mjs';

const target={uid:1,device:2,identity:'authorized-bridge-fixture'};
const waiting={lastChecked:null,state:'waiting',saved:0};
const minute=60000;
const beijing=value=>Date.parse('2026-12-'+value+':00+08:00');
const ok=saved=>({state:'ok',saved,retry:false});

function database(t){
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY); CREATE TABLE devices(id INTEGER PRIMARY KEY);
    INSERT INTO users VALUES (1); INSERT INTO devices VALUES (2);`);
  t.after(()=>db.close());
  return db;
}

test('Petkit schedules first healthy catch-up and starts a new period at 08:00 in Beijing',async t=>{
  const db=database(t);
  let time=beijing('13T07:55'),healthy=false,enabled=false;
  const attempts=[];
  const options={clock:()=>time,targets:()=>healthy?[target]:[],available:async()=>enabled,
    run:async()=>{attempts.push(time);return ok(2);}};
  let schedule=createPetkitAutoHighlights(db,options);
  await schedule.wake();
  assert.deepEqual(schedule.status(target),waiting);
  healthy=true;
  await schedule.wake();
  assert.deepEqual(schedule.status(target),waiting);
  time+=minute;
  enabled=true;
  await Promise.all([schedule.wake(),schedule.wake()]);
  assert.deepEqual(attempts,[time]);
  assert.deepEqual(schedule.status(target),{lastChecked:time,state:'ok',saved:2});
  schedule=createPetkitAutoHighlights(db,options);
  time=beijing('13T07:59');
  await schedule.wake();
  assert.equal(attempts.length,1);
  time=beijing('13T08:00');
  await schedule.wake();
  assert.equal(attempts.length,2);
  assert.equal(attempts[1],time);
  assert.deepEqual(schedule.status(target),{lastChecked:time,state:'ok',saved:2});
  time=beijing('14T07:59');
  await schedule.wake();
  assert.equal(attempts.length,2);
  time=beijing('14T08:00');
  healthy=false;
  await schedule.wake();
  assert.equal(attempts.length,2);
  healthy=true;
  time+=minute;
  await schedule.wake();
  assert.equal(attempts.length,3);
  assert.equal(schedule.status(target).lastChecked,time);
});

test('Petkit persists retry deadlines across restarts and caps attempts per period',async t=>{
  const db=database(t);
  let time=beijing('13T08:05'),calls=0;
  const options={clock:()=>time,targets:()=>[target],available:async()=>true,run:async()=>{
    calls++;
    if(calls===1)return {state:'partial',saved:1,retry:true};
    throw Error('Temporary service failure');
  }};
  let schedule=createPetkitAutoHighlights(db,options);
  await schedule.wake();
  assert.deepEqual(schedule.status(target),{lastChecked:time,state:'partial',saved:1});
  const first=time;
  time=first+14*minute;
  schedule=createPetkitAutoHighlights(db,options);
  await schedule.wake();
  assert.equal(calls,1);
  time=first+15*minute;
  await schedule.wake();
  assert.deepEqual(schedule.status(target),{lastChecked:time,state:'error',saved:1});
  time=first+30*minute;
  await schedule.wake();
  assert.equal(calls,3);
  time=first+60*minute;
  await createPetkitAutoHighlights(db,options).wake();
  assert.equal(calls,3);
  const replacement={...target,identity:'different-registered-device'};
  assert.deepEqual(schedule.status(replacement),waiting);
  const newAuthorization=createPetkitAutoHighlights(db,{...options,targets:()=>[replacement],run:async()=>ok(0)});
  await newAuthorization.wake();
  assert.deepEqual(newAuthorization.status(replacement),{lastChecked:time,state:'ok',saved:0});
  assert.equal(schedule.status(target).saved,1);
});

test('Petkit remembers an interrupted claim and does not replace a later attempt with a stale result',async t=>{
  const db=database(t);
  let time=beijing('13T09:00');
  const options={clock:()=>time,targets:()=>[target],available:async()=>true};
  const first=createPetkitAutoHighlights(db,{...options,run:async()=>ok(1)});
  await first.wake();
  assert.deepEqual(first.status(target),{lastChecked:time,state:'ok',saved:1});

  time=beijing('14T08:00');
  let release,started;
  const reached=new Promise(resolve=>{started=resolve;});
  const interrupted=createPetkitAutoHighlights(db,{...options,run:()=>{
    started();
    return new Promise(resolve=>{release=resolve;});
  }});
  const pending=interrupted.wake();
  await reached;
  assert.deepEqual(interrupted.status(target),waiting);
  let retries=0;
  const restarted=createPetkitAutoHighlights(db,{...options,run:async()=>{retries++;return ok(3);}});
  await restarted.wake();
  assert.equal(retries,0);
  time+=15*minute;
  await restarted.wake();
  assert.equal(retries,1);
  release(ok(9));
  await pending;
  assert.deepEqual(restarted.status(target),{lastChecked:time,state:'ok',saved:3});
});

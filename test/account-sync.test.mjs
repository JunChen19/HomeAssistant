import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomBytes,scryptSync} from 'node:crypto';
import {setImmediate,setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {createContext,runInContext} from 'node:vm';
import {controlRequest,listControls} from '../controls.mjs';
import {discover} from '../discovery.mjs';
import {localDay} from '../petkit.mjs';
import {createWasherHistory} from '../washer-history.mjs';

function websocket(server,token,getResponse){
  server.on('upgrade',(req,socket)=>{
    assert.equal(req.url,'/api/websocket');
    const key=req.headers['sec-websocket-key'];
    const accept=createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+'\r\n\r\n');
    const send=message=>{
      const bytes=Buffer.from(JSON.stringify(message));
      const head=bytes.length<126?Buffer.from([0x81,bytes.length]):Buffer.from([0x81,126,bytes.length>>8,bytes.length&255]);
      socket.write(Buffer.concat([head,bytes]));
    };
    let pending=Buffer.alloc(0),authenticated=false;
    socket.on('data',payload=>{
      pending=Buffer.concat([pending,payload]);
      while(pending.length>=6){
        const op=pending[0]&15,short=pending[1]&127;
        if(op===8){socket.end(Buffer.from([0x88,0]));return;}
        const offset=short===126?4:2, length=short===126?pending.readUInt16BE(2):short;
        if(pending.length<offset+4+length)return;
        const mask=pending.subarray(offset,offset+4),text=pending.subarray(offset+4,offset+4+length);
        for(let n=0;n<text.length;n++)text[n]^=mask[n%4];
        const msg=JSON.parse(text);pending=pending.subarray(offset+4+length);
        if(msg.type==='auth'){
          authenticated=msg.access_token===token;send({type:authenticated?'auth_ok':'auth_invalid'});continue;
        }
        if(authenticated){
          const result=getResponse(msg.type,msg);
          send({id:msg.id,type:'result',success:result!==undefined,result,error:result===undefined?{code:'unknown_command'}:undefined});
        }
      }
    });
    send({type:'auth_required'});
  });
}

test('device alarm emails follow the signed-in account and leave Android events intact',async t=>{
 const folder=mkdtempSync(join(tmpdir(),'nesthub-email-'));
 const password=randomBytes(18).toString('hex'),secret=randomBytes(24).toString('hex');
 const preload=join(folder,'mail.mjs'),sent=join(folder,'messages.jsonl');
 writeFileSync(sent,'');
 // Only replace the transport in the child. Discovery, polling, settings and delivery still use the server.
 writeFileSync(preload,`import {registerHooks} from 'node:module';
 import {appendFileSync} from 'node:fs';
 registerHooks({resolve(name,context,next){
   return name==='nodemailer'?{shortCircuit:true,url:import.meta.url}:next(name,context);
 }});
 export function createTransport(){
   return {async sendMail({to,subject,text}){
     appendFileSync(${JSON.stringify(sent)},JSON.stringify({to,subject,text})+'\\n');
     return {accepted:[to],rejected:[]};
   }};
 }
 export default {createTransport};`);
 const messages=()=>readFileSync(sent,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));
 const food={entity_id:'binary_sensor.food',state:'unavailable',attributes:{}};
 const water={entity_id:'binary_sensor.water',state:'on',attributes:{restored:true}};
 const feeder={entity_id:'sensor.feeder',state:'offline',attributes:{}};
 let online=true,loaded=true;
 const ha=createServer((req,res)=>{
   const ok=online&&req.url==='/api/states'&&req.headers.authorization==='Bearer '+secret;
   res.writeHead(ok?200:503,{'Content-Type':'application/json'});
   res.end(JSON.stringify(ok?[food,water,feeder]:{}));
 });
 websocket(ha,secret,type=>({
   'config_entries/get':[{entry_id:'pets',domain:'petkit',state:loaded?'loaded':'not_loaded'}],
   'config/area_registry/list':[],
   'config/device_registry/list':[
     {id:'feeder',name:'演示喂食机',model:'D4SH',config_entries:['pets']},
     {id:'fountain',name:'演示饮水机',model:'CTW3',config_entries:['pets']},
   ],
   'config/entity_registry/list':[
     {device_id:'feeder',platform:'petkit',entity_id:food.entity_id,translation_key:'food_level_1'},
     {device_id:'feeder',platform:'petkit',entity_id:feeder.entity_id,translation_key:'device_status'},
     {device_id:'fountain',platform:'petkit',entity_id:water.entity_id,translation_key:'lack_warning'},
   ],
 })[type]);
 ha.listen(0,'127.0.0.1');await once(ha,'listening');
 let child,base;
 async function stop(){
   if(child&&child.exitCode===null&&!child.killed){const done=once(child,'exit');child.kill();await done;}
 }
 t.after(async()=>{
   await stop();ha.closeAllConnections();ha.close();rmSync(folder,{recursive:true,force:true});
 });
 async function start(name,smtp={}){
   child=spawn(process.execPath,['--import',pathToFileURL(preload).href,fileURLToPath(new URL('../server.mjs',import.meta.url))],{
     env:{PORT:'0',HUB_HOST:'127.0.0.1',NEST_USER:name,NEST_PASSWORD:password,DATA_DIR:folder,POLL_MS:'300000',...smtp},
     stdio:['ignore','pipe','inherit'],
   });
   const [line]=await once(child.stdout,'data');
   base='http://127.0.0.1:'+line.toString().trim().split(' ').pop()+'/api/';
   return (await api('login','',{name,password})).token;
 }
 async function api(route,token,body,status=200){
   const res=await fetch(base+route,{method:body===undefined?'GET':'POST',signal:AbortSignal.timeout(6000),
     headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)});
   const data=await res.json();
   assert.equal(res.status,status,JSON.stringify(data));
   return data;
 }
 const address='pets+home@example.test',changed='new@example.test';
 const owner=await start('owner');
 const settings=(body,status)=>api('alert-email',owner,body,status);
 await api('alert-email','',undefined,401);
 await api('alert-email','',{email:address},401);
 await api('alert-email/test','',{},401);
 await api('alert-email/test',owner,undefined,405);
 assert.deepEqual(await settings(),{email:'',configured:false,lastStatus:'',lastAt:null});
 assert.equal((await settings({email:address})).configured,false);
 await api('alert-email/test',owner,{},409);
 for(const email of [null,'no-address','a@example.test,b@example.test','a@example.test\r\nBcc: b@example.test']){
   await settings({email},400);
 }
 assert.equal((await settings()).email,address);
 await stop();
 const other=await start('other',{NEST_SMTP_HOST:'smtp.example.test',NEST_SMTP_USER:'sender@example.test',NEST_SMTP_PASSWORD:password});
 await api('alert-email/test',other,{},409);
 assert.deepEqual(await api('alert-email',other),{email:'',configured:true,canTest:true,lastStatus:'',lastAt:null});
 await api('alert-email',other,{email:'other@example.test'});
 assert.deepEqual(await settings(),{email:address,configured:true,canTest:true,lastStatus:'',lastAt:null});
 const sync=async()=>{await delay(2);return api('sync',owner,{});};
 async function checkMail(count,to,pattern){
   for(let i=0;i<120;i++){
     const status=await settings();
     if(status.lastStatus==='sent'&&messages().length>=count){
       assert.ok(status.lastAt>0);
       assert.equal(messages().length,count);
       const mail=messages().at(-1);
       assert.equal(mail.to,to);
       assert.match(mail.subject+' '+mail.text,pattern);
       return;
     }
     await delay(50);
   }
   assert.fail('Timed out waiting for alarm email '+count);
 }
 await api('bridge',owner,{url:'http://127.0.0.1:'+ha.address().port,token:secret});
 const initial=await sync();
 assert.equal(initial.rules.length,2);
 assert.deepEqual(initial.events,[]);
 assert.ok(!JSON.stringify(initial).includes(address));
 food.state='on';water.attributes={};water.state='unknown';
 assert.deepEqual((await sync()).events,[]);
 feeder.state='online';
 await sync();await checkMail(1,address,/1 号粮仓缺粮/);
 loaded=false;food.state='off';
 assert.equal((await sync()).rules.find(r=>r.entity===food.entity_id).active,1);
 loaded=true;
 food.state='unavailable';await sync();
 food.state='on';await sync();
 online=false;await sync();
 online=true;await sync();
 water.state='on';await sync();
 await checkMail(2,address,/饮水机缺水/);
 food.state='off';water.state='off';await sync();
 assert.equal((await settings({email:changed})).email,changed);
 food.state='on';await sync();
 await checkMail(3,changed,/1 号粮仓缺粮/);
 assert.equal((await settings({email:''})).email,'');
 water.state='on';await sync();
 const {events}=await api('updates?after=0',owner);
 assert.deepEqual(events.map(event=>event.kind),['alarm','offline','recovery','alarm','recovery','recovery','alarm','alarm']);
 assert.match(events.at(-1).title,/饮水机缺水/);
 assert.equal((await settings()).email,'');
 assert.equal((await api('alert-email',other)).email,'other@example.test');
 assert.deepEqual(messages().map(mail=>mail.to),[address,address,changed]);
 await api('alert-email/test',other,{to:address},400);
 assert.match((await api('alert-email/test',other,{})).message,/已受理/);
 await api('alert-email/test',other,{},429);
 assert.equal(messages().length,4);
 assert.equal(messages().at(-1).to,'other@example.test');
 assert.match(messages().at(-1).subject,/告警测试/);
 assert.equal((await api('alert-email',other)).lastStatus,'');
});

test('battery alerts confirm sustained readings and deliver one Beijing-time reminder through the phone API',async t=>{
 const folder=mkdtempSync(join(tmpdir(),'nesthub-battery-'));
 const password=randomBytes(18).toString('hex'), secret=randomBytes(24).toString('hex');
 const clock=join(folder,'clock'), preload=join(folder,'clock.mjs');
 writeFileSync(preload,`import {readFileSync} from 'node:fs'; Date.now=()=>Number(readFileSync(${JSON.stringify(clock)},'utf8'));`);
 const time=(day,hhmm)=>Date.parse(`2026-12-${day}T${hhmm}:00+08:00`);
 let at=time('01','08:30');
 function setTime(next){
   at=next;
   writeFileSync(clock+'.next',String(at));
   renameSync(clock+'.next',clock);
 }
 setTime(at);

 const models=[['lock','xiaomi_home','米家门锁'],['water','petkit','小佩饮水机','CTW3'],['robot','roborock','石头扫地机']];
 const sensor=(entity_id,state,attributes={})=>({entity_id,state,attributes});
 let lock='18', water='on',robot='20', activity='idle', reachable=true;
 const ha=createServer((req,res)=>{
   const ok=req.url==='/api/states'&&req.headers.authorization==='Bearer '+secret&&reachable;
   res.writeHead(ok?200:503,{'Content-Type':'application/json'});
   res.end(JSON.stringify(ok?[
     sensor('sensor.lock',lock,{device_class:'battery',unit_of_measurement:'%'}),
     sensor('binary_sensor.water',water,{device_class:'battery'}),
     sensor('vacuum.robot',activity,{battery_level:Number(robot)}),
     sensor('sensor.robot_status',activity),
   ]:{}));
 });
 websocket(ha,secret,type=>({
   'config/device_registry/list':models.map(([id,source,name,model])=>({id,name,model,config_entries:[id],identifiers:[[source,id]]})),
   'config/entity_registry/list':[
     {device_id:'lock',platform:'xiaomi_home',entity_id:'sensor.lock',config_entry_id:'lock'},
     {device_id:'water',platform:'petkit',entity_id:'binary_sensor.water',translation_key:'low_battery',config_entry_id:'water'},
     {device_id:'robot',platform:'roborock',entity_id:'vacuum.robot',config_entry_id:'robot'},
     {device_id:'robot',platform:'roborock',entity_id:'sensor.robot_status',translation_key:'status',config_entry_id:'robot'},
   ],
   'config/area_registry/list':[],
   'config_entries/get':models.map(([entry_id,domain])=>({entry_id,domain,state:'loaded'})),
 })[type]);
 ha.listen(0,'127.0.0.1');await once(ha,'listening');
 let child,base,token;
 async function stop(){
   if(child&&child.exitCode===null&&!child.killed){const done=once(child,'exit');child.kill();await done;}
 }
 t.after(async()=>{
   await stop();ha.closeAllConnections();ha.close();
   rmSync(folder,{recursive:true,force:true});
 });
 async function start(){
   child=spawn(process.execPath,['--import',preload,fileURLToPath(new URL('../server.mjs',import.meta.url))],{
     env:{...process.env,PORT:'0',HUB_HOST:'127.0.0.1',NEST_USER:'demo',NEST_PASSWORD:password,DATA_DIR:folder,POLL_MS:'1000',DISCOVERY_MS:'1000'},
     stdio:['ignore','pipe','inherit']
   });
   const [line]=await once(child.stdout,'data');base='http://127.0.0.1:'+line.toString().trim().split(' ').pop();
 }
 async function api(route,body){
   const res=await fetch(`${base}/api/${route}`,{method:body===undefined?'GET':'POST',signal:AbortSignal.timeout(6000),
     headers:{Authorization:`Bearer ${token??''}`,'Content-Type':'application/json'},body:JSON.stringify(body)});
   const data=await res.json();
   assert.equal(res.status,200,JSON.stringify(data));
   return data;
 }
 async function sync(next=at+1000){setTime(next);return api('sync',{});}
 const batteryRules=home=>home.rules.filter(r=>r.battery);
 const rule=(home,name)=>batteryRules(home).find(r=>home.devices.find(d=>d.id===r.device)?.name===name);
 const eventsOf=(home,kind)=>home.events.filter(e=>e.kind===kind);

 await start();
 ({token}=await api('login',{name:'demo',password}));
 await api('bridge',{url:`http://127.0.0.1:${ha.address().port}`,token:secret});
 let home=await api('sync',{});
 assert.equal(home.devices.find(d=>d.name==='米家门锁').batteryLevel,18);
 assert.equal(home.devices.find(d=>d.name==='小佩饮水机').batteryLevel,null);
 assert.equal(batteryRules(home).length,3);
 assert.ok(batteryRules(home).every(r=>!r.active));

 // Interrupt one pending reading, then verify every signal must finish its own confirmation period.
 for(let i=1;i<=29;i++){
   if(i===2)lock='unavailable';
   if(i===3)lock='18';
   home=await sync(at+30000);
 }
 assert.equal(eventsOf(home,'alarm').length,0);
 home=await sync(at+30000);
 assert.equal(eventsOf(home,'alarm').length,2);
 assert.equal(rule(home,'米家门锁').active,0);
 for(let i=0;i<3;i++)home=await sync(at+30000);
 const initial=(await api('updates?after=0')).events;
 assert.equal(initial.length,3);
 assert.ok(initial.every(e=>e.kind==='alarm'));
 assert.ok(initial.some(e=>/米家门锁.*电池电量低/.test(e.title)&&e.message.includes('18%')));
 const cursor=initial.at(-1).id;

 lock='24';water='unavailable';activity='charging';
 home=await sync(time('02','08:59'));
 assert.equal(rule(home,'石头扫地机').battery.charging,true);
 assert.equal(rule(home,'石头扫地机').active,1);
 assert.equal(rule(home,'小佩饮水机').available,0);
 assert.equal(rule(home,'小佩饮水机').active,1);
 assert.equal(eventsOf(home,'reminder').length,0);
 await stop();await start();
 water='on';
 home=await sync(time('02','09:00'));
 const reminders=(await api(`updates?after=${cursor}`)).events;
 assert.equal(reminders.length,1);
 assert.equal(reminders[0].kind,'reminder');
 assert.match(reminders[0].title,/2 台设备/);
 assert.match(reminders[0].message,/米家门锁（24%）/);
 assert.match(reminders[0].message,/小佩饮水机/);
 assert.doesNotMatch(reminders[0].message,/石头/);

 await stop();await start();
 home=await sync(time('02','10:00'));
 assert.equal(eventsOf(home,'reminder').length,1);
 lock='25';water='off';robot='38';
 home=await sync();
 assert.ok(batteryRules(home).every(r=>!r.active));
 assert.equal(eventsOf(home,'recovery').length,3);
 assert.match(eventsOf(home,'recovery').find(e=>e.title.startsWith('米家门锁')).message,/25%/);

 reachable=false;
 home=await sync(time('03','09:00'));
 assert.ok(home.devices.every(d=>d.batteryLevel===null));
 assert.ok(batteryRules(home).every(r=>!r.available));
 assert.equal(eventsOf(home,'reminder').length,1);
 const caughtUp=(await api(`updates?after=${cursor}`)).events;
 assert.deepEqual(caughtUp.map(e=>e.kind),['recovery','recovery','recovery','offline']);
});

test('discovered brands, alerts and device names survive cross-phone logins and server restarts',async t=>{
 const folder=mkdtempSync(join(tmpdir(),'nesthub-test-')),password=randomBytes(18).toString('hex'),secret=randomBytes(24).toString('hex');
 const voiceKey=randomBytes(16).toString('hex');
 const voiceProvider=join(folder,'voice-provider.mjs');
 writeFileSync(voiceProvider,`const original=globalThis.fetch;
 globalThis.fetch=(url,options)=>{
   if(!String(url).startsWith('https://api.deepseek.com/'))return original(url,options);
   if(options.headers.Authorization!=='Bearer '+${JSON.stringify(voiceKey)})return Promise.resolve(Response.json({}, {status:401}));
   if(String(url).endsWith('/models'))return Promise.resolve(Response.json({data:[{id:'deepseek-flash'}]}));
   const {messages}=JSON.parse(options.body), last=messages.at(-1).content;
   if(last!=='帮我让客厅接台灯的那个通一下电')throw Error('Unexpected cloud request');
   const catalog=JSON.parse(messages[0].content.split('本次动作清单：').at(-1));
   const selected=catalog.find(row=>row.device==='智能插座'&&row.action==='打开电源');
   return Promise.resolve(Response.json({choices:[{finish_reason:'tool_calls',message:{tool_calls:[{type:'function',
     function:{name:'select_action',arguments:JSON.stringify({id:selected.id})}}]}}]}));
 };`);
 let food='off',bin='off',haOnline=true,cloudAvailable=true,feederName='双子星',removed=false;
 let feederId='binary_sensor.dual_food_1', plugState='off', brightness=128, publishImmediately=true, allowControl=true, commandGate,manual=0;
 let litterActivity='idle',litterLock='off',television=false;
 const commands=[];
 const configEntries=[{entry_id:'p',domain:'petkit',state:'loaded'},{entry_id:'n',domain:'neakasa',state:'loaded'},{entry_id:'x',domain:'xiaomi_home',state:'loaded'}];
 const states=()=>[
   {entity_id:feederId,state:food,attributes:{friendly_name:'英文自定义名称'},last_updated:'2026-11-22T00:00:00Z'},
   {entity_id:'text.feed1',state:'0',attributes:{}},
   {entity_id:'sensor.manual1',state:String(manual),attributes:{}},
   {entity_id:'switch.feeding_schedule',state:'on',attributes:{device_id:123456,schedule:[]}},
   {entity_id:'binary_sensor.litter',state:bin,attributes:{friendly_name:'Bin state'}},
   {entity_id:'sensor.litter_status',state:litterActivity,attributes:{}},
   {entity_id:'button.litter_clean',state:'unknown',attributes:{}},
   {entity_id:'switch.litter_child_lock',state:litterLock,attributes:{}},
   {entity_id:'button.test_channel_up_a_2_2',state:'unknown',attributes:{}},
   {entity_id:'switch.xiaomi_plug',state:plugState,attributes:{friendly_name:'智能插座'}},
   {entity_id:'light.xiaomi_indicator',state:'on',attributes:{friendly_name:'指示灯',supported_color_modes:['brightness'],brightness}},
   {entity_id:'switch.xiaomi_diagnostics',state:'off',attributes:{friendly_name:'诊断开关'}}
 ];
 const ha=createServer(async(req,res)=>{
   function send(status, body){
     res.writeHead(status,{'Content-Type':'application/json'});
     res.end(JSON.stringify(body));
   }
   if(req.headers.authorization!=='Bearer '+secret)return send(401,{});
   if(!haOnline)return send(503,{});
   if(req.method==='GET'&&req.url==='/api/states')return send(200,states());
   if(req.method==='GET'&&req.url.startsWith('/api/states/')){
     const item=states().find(row=>row.entity_id===req.url.slice('/api/states/'.length));
     return send(item?200:404,item||{});
   }
   if(req.method==='POST'&&req.url.startsWith('/api/services/')){
     const chunks=[];
     for await(const chunk of req)chunks.push(chunk);
     const body=JSON.parse(Buffer.concat(chunks));
     commands.push([req.url,body]);
     if(!allowControl)return send(403,{});
     await commandGate;
     if(publishImmediately){
       if(req.url==='/api/services/switch/turn_on'){
         if(body.entity_id==='switch.litter_child_lock')litterLock='on';
         else plugState='on';
       }
       if(req.url==='/api/services/switch/turn_off')plugState='off';
       if(req.url==='/api/services/button/press'&&body.entity_id==='button.litter_clean')litterActivity='cleaning';
       if(req.url==='/api/services/light/turn_on')brightness=Math.round(body.brightness_pct*255/100);
       if(req.url==='/api/services/text/set_value')manual+=Number(body.value);
     }
     return send(200,[]);
   }
   send(404,{});
 });
 const dev=(id,entry,domain,did,name,model='')=>({id,name,model,area_id:'room',config_entries:[entry],identifiers:[[domain,did]]});
 const entity=(id,device_id,platform,entity_id,translation_key)=>({id,device_id,platform,entity_id,translation_key});
 websocket(ha,secret,type=>({
   'config_entries/get':configEntries,
   'config/area_registry/list':[{area_id:'room',name:'客厅'}],
   'config/device_registry/list':[
     ...(!removed?[{...dev('feeder','p','petkit','p123',feederName),model_id:'D4SH'}]:[]),
     dev('litter','n','neakasa','l123','猫砂盆'),
     dev('plug','x','xiaomi_home','cn_123','智能插座','chuangmi.plug.v3'),
     ...(television?[dev('tv','x','xiaomi_home','tv-example','测试电视','miir.tv.ir01')]:[]),
     dev('service','x','xiaomi_home','service','内部集成服务')
   ].map(d=>d.id==='service'?{...d,entry_type:'service'}:d),
   'config/entity_registry/list':[
     entity('food-signal','feeder','petkit',feederId,'food_level_1'),
     entity('feed1','feeder','petkit','text.feed1','manual_feed_dual_h1'),
     entity('manual1','feeder','petkit','sensor.manual1','manual_dispensed_hopper_1'),
     entity('plan','feeder','petkit','switch.feeding_schedule','feeding_schedule'),
     entity('bin-signal','litter','neakasa','binary_sensor.litter','bin_full'),
     entity('litter-state','litter','neakasa','sensor.litter_status','device_status'),
     entity('litter-clean','litter','neakasa','button.litter_clean','clean'),
     entity('litter-lock','litter','neakasa','switch.litter_child_lock','child_lock'),
     ...(television?[entity('tv-key','tv','xiaomi_home','button.test_channel_up_a_2_2',null)]:[]),
     {...entity('power','plug','xiaomi_home','switch.xiaomi_plug',null),config_entry_id:'x'},
     entity('led','plug','xiaomi_home','light.xiaomi_indicator',null),
     {...entity('diagnostics','plug','xiaomi_home','switch.xiaomi_diagnostics',null),entity_category:'config'}
   ],
   'nesthub/xiaomi/inventory':cloudAvailable?{state:'ok',devices:[
     {id:'cn_123',name:'插座云端名称',online:true,home:'我的家',room:'卧室'},
     {id:'cn_456',name:'米家门铃',online:true,home:'我的家',room:'玄关'}
   ]}:{state:'error',devices:[]}
 })[type]);
 ha.listen(0,'127.0.0.1');await once(ha,'listening');t.after(()=>{ha.closeAllConnections();ha.close();});
 let child,base;
 async function start(name='owner'){
   child=spawn(process.execPath,['--import',pathToFileURL(voiceProvider).href,fileURLToPath(new URL('../server.mjs',import.meta.url))],{env:{...process.env,PORT:'0',HUB_HOST:'127.0.0.1',NEST_USER:name,NEST_PASSWORD:password,DATA_DIR:folder,POLL_MS:'1000',DISCOVERY_MS:'1000'},stdio:['ignore','pipe','pipe']});
   child.stderr.on('data',()=>{});
   const [line]=await once(child.stdout,'data');base='http://127.0.0.1:'+line.toString().trim().split(' ').pop();
 }
 async function stop(){if(child&&child.exitCode===null&&!child.killed){const ended=once(child,'exit');child.kill();await ended;}}
 t.after(stop);
 async function call(path,token='',payload){const res=await fetch(base+'/api/'+path,{method:payload===undefined?'GET':'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:payload===undefined?undefined:JSON.stringify(payload)});return {status:res.status,data:await res.json()};}
 const enter=async(name='owner')=>(await call('login','',{name,password})).data.token;
 const get=async token=>(await call('home',token)).data;
 async function until(fn){for(let i=0;i<65;i++){const value=await fn();if(value)return value;await delay(120);}throw Error('condition not reached');}

 await start();assert.equal((await call('home')).status,401);assert.equal((await call('login','',{name:'owner',password:'bad'})).status,401);
 const first=await enter();assert.ok(first);
 let home=await get(first);assert.equal(home.devices.length,0);
 assert.equal((await call('bridge',first,{url:'http://127.0.0.1:'+ha.address().port,token:secret})).status,200);
 home=await until(async()=>{const h=await get(first);return h.devices.length===4?h:null;});
 assert.deepEqual(home.rules.map(r=>r.label).sort(),['1 号粮仓缺粮','集便仓已满'].sort());
 assert.equal(home.devices.filter(d=>d.source==='xiaomi_home').length,2);
 assert.equal(home.devices.find(d=>d.name==='米家门铃').status,'inventory');
 assert.equal(home.devices.find(d=>d.name==='智能插座').area,'客厅');
 assert.equal(home.sources.find(s=>s.id==='xiaomi_home').inventory,'complete');
 assert.ok(!JSON.stringify(home).includes(secret));
 const devId=home.devices.find(d=>d.name===feederName).id;
 const second=await enter();assert.notEqual(first,second);assert.equal((await get(second)).devices.length,4);
 const feederCustomName='早餐小站';
 const renameFeeder={device:devId,name:' '+feederCustomName+' '};
 assert.equal((await call('device-name','',renameFeeder)).status,401);
 assert.equal((await call('device-name',first,{...renameFeeder,device:String(devId)})).status,400);
 assert.equal((await call('device-name',first,{...renameFeeder,name:null})).status,400);
 assert.equal((await call('device-name',first,{...renameFeeder,name:'甲'.repeat(41)})).status,400);
 assert.equal((await call('device-name',first,{...renameFeeder,device:99999})).status,404);
 const renameResult=await call('device-name',first,renameFeeder);
 assert.equal(renameResult.status,200);
 assert.deepEqual(renameResult.data,{id:devId,name:feederCustomName,originalName:feederName,customName:feederCustomName});
 const renamedFeeder=(await get(second)).devices.find(d=>d.id===devId);
 assert.equal(renamedFeeder.name,feederCustomName);
 assert.equal(renamedFeeder.petkit.kind,'feeder');
 assert.equal(renamedFeeder.status,home.devices.find(d=>d.id===devId).status);
 const visibility={device:devId,hidden:true};
 assert.equal(home.devices.find(d=>d.id===devId).hidden,false);
 assert.equal((await call('device-visibility','',visibility)).status,401);
 assert.equal((await call('device-visibility',first,{...visibility,hidden:'true'})).status,400);
 assert.equal((await call('device-visibility',first,visibility)).data.devices.find(d=>d.id===devId).hidden,true);
 assert.equal((await get(second)).devices.find(d=>d.id===devId).hidden,true);
 const plug=home.devices.find(d=>d.name==='智能插座');
 const plugCommand={device:plug.id,entity:'switch.xiaomi_plug',control:'power',value:true,confirmed:true};
 assert.deepEqual(plug.controls.map(c=>c.entity),['switch.xiaomi_plug','light.xiaomi_indicator']);
 assert.equal(home.devices.find(d=>d.name==='米家门铃').controls?.length||0,0);
 assert.equal((await call('control','',plugCommand)).status,401);
 for(const value of [true,false])
   assert.equal((await call('control',first,{...plugCommand,value,confirmed:false})).status,409);
 assert.equal((await call('control',first,{...plugCommand,device:devId})).status,404);
 assert.equal((await call('control',first,{...plugCommand,entity:'switch.xiaomi_diagnostics'})).status,404);
 assert.equal((await call('control',first,{...plugCommand,value:'on'})).status,400);
 const dim={device:plug.id,entity:'light.xiaomi_indicator',control:'brightness',value:65};
 assert.equal((await call('control',first,{...dim,value:110})).status,400);
 assert.equal(commands.length,0);
 let releaseCommand;
 commandGate=new Promise(resolve=>{releaseCommand=resolve;});
 const inFlight=call('control',first,plugCommand);
 try{
   await until(()=>commands.length===1);
   assert.equal((await call('control',second,{...plugCommand,value:false})).status,409);
 }finally{releaseCommand();commandGate=undefined;}
 const powerResult=await inFlight;
 assert.equal(powerResult.status,200);
 assert.equal(powerResult.data.confirmed,true);
 assert.deepEqual(commands[0],['/api/services/switch/turn_on',{entity_id:'switch.xiaomi_plug'}]);
 assert.equal((await get(second)).devices.find(d=>d.id===plug.id).controls[0].operations[0].value,true);
 const dimResult=await call('control',first,dim);
 assert.equal(dimResult.data.confirmed,true);
 assert.deepEqual(commands[1],['/api/services/light/turn_on',{entity_id:'light.xiaomi_indicator',brightness_pct:65}]);
 publishImmediately=false;
 assert.equal((await call('control',first,{...plugCommand,value:false})).data.confirmed,false);
 assert.equal((await get(second)).devices.find(d=>d.id===plug.id).controls[0].operations[0].value,true);
 plugState='off';publishImmediately=true;
 await until(async()=>!(await get(second)).devices.find(d=>d.id===plug.id).controls[0].operations[0].value);
 allowControl=false;
 assert.equal((await call('control',first,plugCommand)).status,502);
 allowControl=true;
 plugState='unavailable';
 assert.equal((await call('control',first,plugCommand)).status,409);
 assert.equal(commands.length,4);
 plugState='off';
 const feed={device:devId,action:'feed',hopper:1,amount:2,nonce:'4a7da646-45fc-4ab6-9742-c544e81045f5'};
 assert.equal((await call('petkit-action',first,{...feed,amount:11})).status,400);
 assert.equal((await call('petkit-action',first,{...feed,hopper:2})).status,404);
 const fed=await call('petkit-action',first,feed);
 assert.equal(fed.status,200);
 assert.equal(fed.data.recorded,true);
 assert.deepEqual(commands[4],['/api/services/text/set_value',{entity_id:'text.feed1',value:'2'}]);
 assert.equal((await call('petkit-action',second,feed)).status,409);
 assert.equal(commands.length,5);
 const litter=home.devices.find(d=>d.source==='neakasa');
 const clean={device:litter.id,entity:'button.litter_clean',control:'clean'};
 assert.equal(litter.neakasa.activity,'idle');
 assert.equal(litter.controls.find(c=>c.entity===clean.entity).operations[0].enabled,true);
 litterActivity='cat_present';
 assert.equal((await call('control',first,clean)).status,409);
 assert.equal(commands.length,5);
 litterActivity='idle';
 assert.equal((await call('control',first,clean)).data.confirmed,true);
 assert.deepEqual(commands[5],['/api/services/button/press',{entity_id:'button.litter_clean'}]);
 assert.equal((await call('control',first,{device:litter.id,entity:'switch.litter_child_lock',control:'power',value:true})).data.confirmed,true);
 assert.deepEqual(commands[6],['/api/services/switch/turn_on',{entity_id:'switch.litter_child_lock'}]);
 television=true;
 const remoteHome=(await call('sync',first,{})).data;
 const tv=remoteHome.devices.find(d=>d.xiaomi?.kind==='tv');
 assert.ok(tv.controls[0].remote);
 assert.equal(tv.status,'unknown');
 const tvResult=await call('control',first,{device:tv.id,entity:'button.test_channel_up_a_2_2',control:'press'});
 assert.equal(tvResult.data.acceptedOnly,true);
 assert.equal(tvResult.data.confirmed,false);
 assert.deepEqual(commands[7],['/api/services/button/press',{entity_id:'button.test_channel_up_a_2_2'}]);
 television=false;
 assert.equal((await call('sync',first,{})).data.devices.some(d=>d.id===tv.id),false);
 assert.equal((await call('petkit-album',first,{device:devId})).status,200);
 const today=localDay(),folderForVideo=join(folder,'petkit-album','1',String(devId),today);
 mkdirSync(folderForVideo,{recursive:true});
 writeFileSync(join(folderForVideo,'original.mp4'),'0000ftyp nesthub media test');
 const reader=new DatabaseSync(join(folder,'nesthub.sqlite'));
 reader.prepare('INSERT INTO petkit_media(device,day,name,stamp,version) VALUES(?,?,?,?,?)').run(devId,today,'original',0,'test');
 reader.close();
 const {data:{ticket}}=await call('petkit-ticket',first,{device:devId,day:today,name:'original'});
 assert(ticket);
 const media=`${base}/api/petkit-media/${devId}/${today}/original`;
 assert.equal((await fetch(media)).status,401);
 const range=await fetch(`${media}?ticket=${encodeURIComponent(ticket)}`,{headers:{Range:'bytes=4-7'}});
 assert.equal(range.status,206);assert.equal(await range.text(),'ftyp');
 assert.equal((await fetch(`${media.replace('/original','/review')}?ticket=${encodeURIComponent(ticket)}`)).status,401);
 assert.match((await fetch(`${media}/download?ticket=${encodeURIComponent(ticket)}`,{method:'HEAD'})).headers.get('content-disposition'),/petkit-vlog/);
 food='on';bin='on';await until(async()=>(await get(first)).events.filter(e=>e.kind==='alarm').length===2);
 const delivery=(await call('updates?after=0',second)).data.events;
 assert.equal(delivery.length,2);assert.equal(delivery[0].kind,'alarm');
 feederName='重命名双子星';feederId='binary_sensor.renamed_hopper';cloudAvailable=false;
 home=await until(async()=>{const h=await get(first);return h.devices.some(d=>d.id===devId&&d.originalName===feederName)&&h.rules.some(r=>r.entity===feederId)?h:null;});
 assert.equal(home.devices.find(d=>d.id===devId).name,feederCustomName);
 assert.equal(home.events.length,2);assert.equal(home.devices.filter(d=>d.source==='xiaomi_home').length,2);
 assert.equal(home.sources.find(s=>s.id==='xiaomi_home').inventory,'stale');
 food='unavailable';await until(async()=>(await get(first)).rules.find(r=>r.entity===feederId).available===0);
 assert.equal((await get(first)).rules.find(r=>r.entity===feederId).active,1);
 haOnline=false;await until(async()=>(await get(first)).bridge.error);
 haOnline=true;food='off';bin='off';cloudAvailable=true;
 await until(async()=>(await get(second)).events.filter(e=>e.kind==='recovery').length>=3);
 await stop();await start();home=await get(second);assert.equal(home.rules.length,2);assert.ok(home.devices.some(d=>d.id===devId));
 assert.equal(home.devices.find(d=>d.id===devId).hidden,true);
 assert.equal(home.devices.find(d=>d.id===devId).name,feederCustomName);
 assert.equal((await call('device-visibility',second,{...visibility,hidden:false})).data.devices.find(d=>d.id===devId).hidden,false);
 assert.equal((await get(first)).devices.find(d=>d.id===devId).hidden,false);
 const restored=await call('device-name',second,{device:devId,name:'  '});
 assert.equal(restored.status,200);
 assert.equal(restored.data.name,feederName);
 assert.equal(restored.data.originalName,feederName);
 assert.equal((await get(first)).devices.find(d=>d.id===devId).name,feederName);
 assert.equal((await call('voice/settings')).status,401);
 assert.equal((await call('voice/settings',first,{devices:[-1]})).status,400);
 assert.equal((await call('voice/settings',first,{devices:[plug.id],apiKey:'rejected-test-key'})).status,422);
 assert.equal((await call('voice/settings',first)).data.configured,false);
 const voiceConfig=(await call('voice/settings',first,{devices:[plug.id,litter.id],apiKey:voiceKey})).data;
 assert.equal(voiceConfig.configured,true);assert.ok(!JSON.stringify(voiceConfig).includes(voiceKey));
 assert.deepEqual((await call('voice/settings',second)).data.devices,[plug.id,litter.id]);
 const beforeUsage=commands.length;
 const usage=(await call('voice/command',second,{text:'打开客厅插座用电详情'})).data;
 assert.equal(usage.followUp,true);
 assert.deepEqual((await call('voice/command',second,{text:'确认跳转',followUp:true})).data.navigate,
   {kind:'plug_usage',device:plug.id});
 assert.equal(commands.length,beforeUsage);
 const sayPlug=async text=>{
   const pending=await call('voice/command',second,{text});
   assert.equal(pending.data.followUp,true);
   assert.match(pending.data.reply,/确认/);
   return (await call('voice/command',second,{text:'确认执行',followUp:true})).data.reply;
 };
 const beforeVoice=commands.length;
 assert.match(await sayPlug('关闭客厅插座'),/关闭电源.*设备状态已更新/);
 assert.deepEqual(commands[beforeVoice],['/api/services/switch/turn_off',{entity_id:'switch.xiaomi_plug'}]);
 assert.equal(await sayPlug('帮我让客厅接台灯的那个通一下电'),'智能插座已执行打开电源。');
 assert.deepEqual(commands[beforeVoice+1],['/api/services/switch/turn_on',{entity_id:'switch.xiaomi_plug'}]);
 assert.equal((await call('voice/command',second,{text:'不要打开客厅插座'})).status,200);
 assert.equal(commands.length,beforeVoice+2);
 assert.match((await call('voice/command',second,{text:'猫砂盆集便仓满了吗'})).data.reply,/未满/);
 const plugCustomName='阅读角';
 assert.equal((await call('device-name',first,{device:plug.id,name:plugCustomName})).status,200);
 const voiceRenamed=(await call('voice/settings',second)).data;
 assert.deepEqual(voiceRenamed.devices,[plug.id,litter.id]);
 assert.equal(voiceRenamed.candidates.find(d=>d.id===plug.id).name,plugCustomName);
 assert.ok((await call('voice/vocabulary',second)).data.words.includes(plugCustomName));
 assert.match(await sayPlug('关闭'+plugCustomName),/阅读角.*关闭电源.*设备状态已更新/);
 assert.deepEqual(commands[beforeVoice+2],['/api/services/switch/turn_off',{entity_id:'switch.xiaomi_plug'}]);
 assert.equal((await get(second)).devices.find(d=>d.id===plug.id).controls[0].operations[0].value,false);
 removed=true;await until(async()=>!(await get(second)).devices.some(d=>d.id===devId));
 await call('logout',first,{});assert.equal((await call('home',first)).status,401);assert.equal((await call('home',second)).status,200);
 await stop();await start('another');const other=await enter('another');assert.equal((await get(other)).devices.length,0);
 assert.equal((await call('control',other,plugCommand)).status,404);
 assert.equal((await call('device-visibility',other,{...visibility,device:plug.id})).status,404);
 assert.equal((await call('device-name',other,{device:plug.id,name:'另一账号名称'})).status,404);
 assert.equal((await get(second)).devices.find(d=>d.id===plug.id).name,plugCustomName);
 assert.equal((await get(other)).events.length,0);
 await stop();
 const db=new DatabaseSync(join(folder,'nesthub.sqlite'));assert.notEqual(db.prepare('SELECT secret FROM bridge').get().secret,secret);
 assert.notEqual(db.prepare('SELECT hash FROM users').get().hash,password);
 assert.ok(db.prepare('SELECT secret FROM voice_settings').get().secret);
 assert.notEqual(db.prepare('SELECT secret FROM voice_settings').get().secret,voiceKey);
 assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');db.close();
});

test('PETKIT routes validate both hoppers, the feeding schedule, camera and fountain care',async t=>{
 const folder=mkdtempSync(join(tmpdir(),'nesthub-petkit-api-'));
 const token=randomBytes(24).toString('hex'),password=randomBytes(18).toString('hex');
 const entities=[],states=new Map(),commands=[];
 const add=(device_id,entity_id,translation_key,state,attributes={})=>{
   entities.push({device_id,entity_id,translation_key,platform:'petkit'});
   const item={entity_id,state,attributes};states.set(entity_id,item);return item;
 };
 const plan=add('feeder','switch.plan','feeding_schedule','on',{device_id:123456,schedule:[],capabilities:{today_skip:true}});
 const camera=add('feeder','switch.camera','camera','on');
 const cameraEntity=add('feeder','camera.preview','camera','idle',{supported_features:2});
 const sensitivity=add('feeder','select.eat_sensitivity','eat_detection_sensitivity','Low',{options:['Low','Mid','High']});
 add('feeder','button.replenished','food_replenished','unknown');
 add('feeder','button.sound','play_sound','unknown');
 const feederLight=add('feeder','switch.feeder_light','indicator_light','on');
 const desiccant=add('feeder','sensor.desiccant','desiccant_left_days','4');
 add('feeder','button.desiccant','reset_desiccant','unknown');
 const hoppers=[1,2].map(hopper=>{
   add('feeder',`text.feed_${hopper}`,`manual_feed_dual_h${hopper}`,'0');
   return add('feeder',`sensor.feed_${hopper}`,`manual_dispensed_hopper_${hopper}`,'0');
 });
 add('fountain','sensor.drinks','drink_times','3');
 const filter=add('fountain','sensor.filter','filter_percent','42');
 const resetFilter=add('fountain','button.filter','reset_filter','unknown');
 const pause=add('fountain','button.pause','pause','unknown');
 const resume=add('fountain','button.resume','resume','unavailable');
 const ffmpeg=process.env.NEST_TEST_FFMPEG||'ffmpeg',streams=new Map();
 try{execFileSync(ffmpeg,['-version'],{stdio:'ignore'});}catch{t.diagnostic('FFmpeg unavailable for live snapshot checks');}
 for(const [id,color] of [['a','blue'],['b','red']]){
   try{
     const media=execFileSync(ffmpeg,['-hide_banner','-loglevel','error','-f','lavfi','-i',`color=c=${color}:size=160x90:rate=12`,
       '-t','0.5','-c:v','libx264','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1']);
     const offset=media.indexOf('moof')-4;
     assert.ok(offset>0);
     streams.set(id,[media.subarray(0,offset),media.subarray(offset)]);
   }catch(error){if(error.code!=='ENOENT')throw error;}
 }
 let activeStream='a',foreignPlaylist=false,assetRedirect=false,missingStream=false;
 const liveRequests=[];
 let stalledAsset;
 const ha=createServer(async(req,res)=>{
   const send=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(value));};
   if(req.headers.authorization!=='Bearer '+token)return send(401,{});
   if(req.url==='/api/states')return send(200,[...states.values()]);
   if(req.url.startsWith('/api/states/')){
     const item=states.get(req.url.slice('/api/states/'.length));return send(item?200:404,item||{});
   }
   const url=new URL(req.url,'http://localhost');
   const live=/^\/api\/hls\/([ab])\/((?:master_)?playlist\.m3u8|init\.mp4|segment\/[456](?:\.0)?\.m4s)$/.exec(url.pathname);
   if(live&&streams.has(live[1])){
     liveRequests.push(req.url);
     const [init,segment]=streams.get(live[1]);
     if(missingStream)return send(404,{error:'private upstream details '+token});
     if(live[2]==='master_playlist.m3u8')return res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100000\nplaylist.m3u8\n');
     if(live[2]==='playlist.m3u8'&&foreignPlaylist)return res.end('#EXTM3U\n#EXT-X-MAP:URI="https://example.invalid/init.mp4"\n');
     if(live[2]==='playlist.m3u8')return res.end(live[1]==='a'?'#EXTM3U\n#EXTINF:0.5,\n./segment/4.m4s\n':
       '#EXTM3U\n#EXT-X-PART:DURATION=0.5,URI="./segment/4.0.m4s",INDEPENDENT=YES\n');
     if(live[2]==='segment/6.m4s'){stalledAsset=res;return;}
     if(live[2]==='segment/5.m4s'&&assetRedirect){res.writeHead(302,{Location:'/api/states'});return res.end();}
     if(live[2]==='segment/5.m4s')return res.end(streams.get('b')[1]);
     return res.end(live[2]==='init.mp4'?init:segment);
   }
   if(!req.url.startsWith('/api/services/'))return send(404,{});
   const chunks=[];for await(const chunk of req)chunks.push(chunk);
   const args=JSON.parse(Buffer.concat(chunks));commands.push([req.url,args]);
   switch(req.url.split('/').at(-1)){
     case 'set_value':hoppers[Number(args.entity_id.at(-1))-1].state=args.value;break;
     case 'turn_on':case 'turn_off':states.get(args.entity_id).state=req.url.endsWith('turn_on')?'on':'off';break;
     case 'select_option':states.get(args.entity_id).state=args.option;break;
     case 'press':
       if(args.entity_id==='button.filter')filter.state='100';
       if(args.entity_id==='button.desiccant')desiccant.state='30';
       if(args.entity_id==='button.pause'){pause.state='unavailable';resume.state='unknown';}
       if(args.entity_id==='button.resume'){pause.state='unknown';resume.state='unavailable';}
       break;
     case 'add_feeding_schedule_entry':plan.attributes.schedule=[{...args,key:'breakfast',enabled:true}];break;
     case 'edit_feeding_schedule_entry':plan.attributes.schedule=[{...args,enabled:true}];break;
     case 'remove_feeding_schedule_entry':plan.attributes.schedule=[];break;
     case 'skip_scheduled_feed':Object.assign(plan.attributes.schedule[0],{status:'skipped',native_status:'cancelled'});break;
   }
   return send(200,[]);
 });
 websocket(ha,token,(type,msg)=>({
   'config_entries/get':[{entry_id:'p',domain:'petkit',state:'loaded'}],
   'config/area_registry/list':[],
   'config/device_registry/list':[['feeder','D4SH'],['fountain','CTW3']].map(([id,model_id])=>({
     id,name:id,model_id,config_entries:['p'],identifiers:[['petkit',id]],
   })),
   'config/entity_registry/list':entities,
   'camera/stream':msg.entity_id==='camera.preview'&&msg.format==='hls'?{url:`/api/hls/${activeStream}/master_playlist.m3u8`}:undefined,
 })[type]);
 ha.listen(0,'127.0.0.1');await once(ha,'listening');
 const clock=Date.parse('2026-11-30T06:15:00+08:00');
 const child=spawn(process.execPath,['--import',`data:text/javascript,${encodeURIComponent(`const read=Date.now,started=read();Date.now=()=>${clock}+read()-started`)}`,
   fileURLToPath(new URL('../server.mjs',import.meta.url))],{env:{...process.env,
   PORT:'0',HUB_HOST:'127.0.0.1',NEST_USER:'pet-test',NEST_PASSWORD:password,DATA_DIR:folder},stdio:['ignore','pipe','pipe']});
 t.after(async()=>{
   if(child.exitCode===null){const ended=once(child,'exit');child.kill();await ended;}
   ha.closeAllConnections();ha.close();rmSync(folder,{recursive:true,force:true});
 });
 const [line]=await once(child.stdout,'data'),base='http://127.0.0.1:'+line.toString().trim().split(' ').pop();
 let session='';
 const call=async(path,body,credential=session)=>{
   const response=await fetch(`${base}/api/${path}`,{method:'POST',headers:{Authorization:`Bearer ${credential}`,
     'Content-Type':'application/json'},body:JSON.stringify(body)});
   return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')};
 };
 session=(await call('login',{name:'pet-test',password})).data.token;
 assert.equal((await call('bridge',{url:`http://127.0.0.1:${ha.address().port}`,token})).status,200);
 let {data:home}=await call('sync',{});
 const feeder=home.devices.find(d=>d.petkit.kind==='feeder');
 const fountain=home.devices.find(d=>d.petkit.kind==='fountain');
 const action=(device,options)=>call('petkit-action',{device:device.id,...options});
 const {data:album}=await call('petkit-album',{device:feeder.id});
 const albumTicket=encodeURIComponent(album.thumbnailTicket);
 const thumbPath=`${base}/api/petkit-media/${feeder.id}/${album.today}`;
 assert.equal((await fetch(`${thumbPath}/thumb-1795822800?ticket=${albumTicket}`)).status,404);
 assert.equal((await fetch(`${thumbPath}/thumb-1795822800`)).status,401);
 assert.equal((await fetch(`${thumbPath}/clip-1795822800?ticket=${albumTicket}`)).status,401);
 assert.equal((await fetch(`${base}/api/petkit-media/${fountain.id}/${album.today}/thumb-1795822800?ticket=${albumTicket}`)).status,401);
 const {data:calendar}=await call('petkit-album',{device:feeder.id,calendar:true,day:'2026-11-29'});
 assert.deepEqual(calendar.days,[calendar.today]);
 assert.deepEqual(calendar.selected,{day:calendar.today,review:null,cover:false,clips:[]});
 const dayTicket=encodeURIComponent(calendar.mediaTicket);
 assert.equal((await fetch(`${thumbPath}/thumb-1795822800?ticket=${dayTicket}`)).status,404);
 assert.equal((await fetch(`${thumbPath}/clip-1795822800?ticket=${dayTicket}`)).status,404);
 assert.equal((await fetch(`${base}/api/petkit-media/${feeder.id}/2026-11-29/clip-1795822800?ticket=${dayTicket}`)).status,401);
 const feed={action:'feed',hopper:2,amount:3,nonce:'4a7da646-45fc-4ab6-9742-c544e81045f5'};
 assert.equal((await action(fountain,feed)).status,404);
 assert.equal((await action(feeder,feed)).data.recorded,true);
 assert.equal(hoppers[0].state,'0');assert.equal(hoppers[1].state,'3');
 const meal={action:'meal',revision:feeder.petkit.plan.revision,hour:7,minute:0,weekdays:[1,3],values:[1,2],label:'验证餐次'};
 const added=await action(feeder,{...meal,kind:'add'});
 assert.equal(added.data.confirmed,true);
 assert.equal((await action(feeder,{...meal,kind:'remove',key:'breakfast'})).status,409);
 const revision=result=>result.data.home.devices.find(d=>d.id===feeder.id).petkit.plan.revision;
 const changed=await action(feeder,{...meal,kind:'edit',revision:revision(added),key:'breakfast',values:[3,1]});
 assert.equal(changed.data.confirmed,true);
 const timeline=changed.data.home.devices.find(d=>d.id===feeder.id).petkit.timeline;
 assert.equal(timeline.upcoming.length,5);
 assert.ok(timeline.past.at<clock);
 const single=timeline.upcoming.find(row=>row.day!==localDay(clock)&&row.canSkip);
 const occurrence={key:single.key,at:single.at};
 const queued=await action(feeder,{action:'skip-meal',...occurrence});
 assert.equal(queued.status,200);
 assert.deepEqual(queued.data.home.devices.find(d=>d.id===feeder.id).petkit.timeline.upcoming.filter(row=>row.skip).map(row=>[row.at,row.skip]),[[single.at,'queued']]);
 assert.equal(commands.some(([url])=>url.endsWith('/skip_scheduled_feed')),false);
 const withdrawn=await action(feeder,{action:'undo-skip',...occurrence});
 assert.equal(withdrawn.status,200);
 assert.equal(withdrawn.data.home.devices.find(d=>d.id===feeder.id).petkit.timeline.upcoming.some(row=>row.skip),false);
 Object.assign(plan.attributes.schedule[0],{today:true,status:'pending'});
 ({data:home}=await call('sync',{}));
 const today=home.devices.find(d=>d.id===feeder.id).petkit.timeline.upcoming[0];
 assert.equal(today.canSkip,true);
 assert.equal((await action(feeder,{action:'skip-meal',at:today.at,key:today.key})).status,200);
 for(let attempt=0;attempt<30;attempt++){
   const response=await fetch(`${base}/api/home`,{headers:{Authorization:`Bearer ${session}`}});
   home=await response.json();
   if(home.devices.find(d=>d.id===feeder.id).petkit.timeline.upcoming[0].nativeStatus==='cancelled')break;
   await delay(30);
 }
 assert.deepEqual(commands.filter(([url])=>url.endsWith('/skip_scheduled_feed')),
   [['/api/services/petkit/skip_scheduled_feed',{device_id:123456,time:'07:00'}]]);
 const confirmed=home.devices.find(d=>d.id===feeder.id).petkit.timeline;
 assert.equal(confirmed.upcoming[0].nativeStatus,'cancelled');
 assert.equal(confirmed.upcoming[1].nativeStatus,'');
 assert.equal((await action(feeder,{...meal,kind:'remove',revision:revision(changed),key:'breakfast'})).data.confirmed,true);
 if(streams.size){
   const image=await call('petkit-camera',{device:feeder.id});
   assert.equal(image.status,200);
   assert.match(image.data.src,/^data:image\/jpeg;base64,\/9j\//);
   assert.ok(image.data.captured>0);

   assert.equal((await call('petkit-live/start',{device:fountain.id})).status,404);
   assert.equal((await call('petkit-live/start',{device:feeder.id},'')).status,401);
   const other=(await call('login',{name:'pet-test',password})).data.token;
   const beforeRetry=commands.length;
   cameraEntity.state='unavailable';
   const synced=await call('sync',{});
   const preview=synced.data.devices.find(d=>d.id===feeder.id).petkit.camera;
   assert.equal(preview.available,false);
   assert.equal(preview.retryable,true);
   assert.equal((await call('petkit-camera',{device:feeder.id})).status,409);
   activeStream='invalid';
   const malformed=await call('petkit-live/start',{device:feeder.id});
   assert.equal(malformed.status,502);
   assert.deepEqual(malformed.data,{error:'Home Assistant 返回的直播地址格式不受支持。'});
   activeStream='a';
   missingStream=true;
   const blocked=await call('petkit-live/start',{device:feeder.id});
   assert.equal(blocked.status,200);
   const blockedId=blocked.data.id;
   const unavailable=await fetch(`${base}/api/petkit-live/${blockedId}/master_playlist.m3u8`,
     {headers:{Cookie:blocked.cookie.split(';')[0]}});
   assert.equal(unavailable.status,404);
   const reason='Home Assistant 未提供相机直播流（404），请检查小佩集成和相机状态。';
   assert.deepEqual(await unavailable.json(),{error:reason});
   assert.deepEqual((await call('petkit-live/stop',{id:blockedId},other)).data,{ok:true});
   assert.deepEqual((await call('petkit-live/stop',{id:blockedId})).data,{ok:true,reason});
   assert.deepEqual((await call('petkit-live/stop',{id:blockedId})).data,{ok:true});
   missingStream=false;
   const opened=await call('petkit-live/start',{device:feeder.id});
   assert.equal(opened.status,200);
   const {id}=opened.data;
   assert.notEqual(id,blockedId);
   assert.deepEqual(Object.keys(opened.data),['id']);
   assert.match(opened.cookie,new RegExp('^nest_live_'+id+'=[a-f0-9]{32}; Max-Age=7200; HttpOnly; SameSite=Strict$'));
   const cookie=opened.cookie.split(';')[0];
   const path=`${base}/api/petkit-live/${id}/`;
   const play=(file,headers={Cookie:cookie})=>fetch(path+file,{headers});
   assert.equal((await play('master_playlist.m3u8',{})).status,401);
   assert.equal((await play('master_playlist.m3u8',{Authorization:'Bearer '+other})).status,404);
   assert.equal((await call('petkit-live/stop',{id},other)).status,200);
   const master=await play('master_playlist.m3u8');
   assert.equal(master.status,200);
   assert.equal(master.headers.get('cache-control'),'private, no-store');
   assert.match(await master.text(),/\nplaylist\.m3u8\n$/);
   assert.equal(commands.length,beforeRetry);
   cameraEntity.state='idle';
   await call('sync',{});
   assert.equal((await play('playlist.m3u8?_HLS_msn=4&_HLS_part=0')).status,200);
   assert.equal(liveRequests.at(-1),'/api/hls/a/playlist.m3u8?_HLS_msn=4&_HLS_part=0');
   const beforeInvalid=liveRequests.length;
   assert.equal((await play('playlist.m3u8?url=https://example.invalid')).status,400);
   assert.equal((await play('playlist.m3u8?_HLS_part=0')).status,400);
   assert.equal((await play('playlist.m3u8?_HLS_msn=4&_HLS_msn=5')).status,400);
   assert.equal(liveRequests.length,beforeInvalid);
   assert.deepEqual(Buffer.from(await (await play('init.mp4')).arrayBuffer()),streams.get('a')[0]);
   assert.deepEqual(Buffer.from(await (await play('segment/4.m4s',{Authorization:'Bearer '+session})).arrayBuffer()),streams.get('a')[1]);
   assert.deepEqual(Buffer.from(await (await play('segment/5.m4s')).arrayBuffer()),streams.get('b')[1]);
   foreignPlaylist=true;
   assert.equal((await play('playlist.m3u8')).status,502);
   foreignPlaylist=false;
   assetRedirect=true;
   assert.equal((await play('segment/5.m4s')).status,502);
   assetRedirect=false;
   assert.equal((await play('segment/5.m4s')).status,200);
   const stalled=play('segment/6.m4s');
   for(let index=0;!stalledAsset&&index<25;index++)await delay(12);
   assert.ok(stalledAsset);
   const dropped=once(stalledAsset,'close');
   assert.deepEqual((await call('petkit-live/stop',{id})).data,{ok:true});
   await dropped;
   assert.equal((await stalled).status,404);
   assert.equal((await play('playlist.m3u8')).status,401);
   const reopened=await call('petkit-live/start',{device:feeder.id,secure:true});
   assert.equal(reopened.status,200);
   assert.match(reopened.cookie,/; Secure$/);
   assert.notEqual(reopened.data.id,id);
   const onAnotherLogin=await call('petkit-live/start',{device:feeder.id},other);
   assert.equal(onAnotherLogin.status,200);
   assert.equal((await call('logout',{},other)).status,200);
   const revokedCookie=onAnotherLogin.cookie.split(';')[0];
   assert.equal((await fetch(`${base}/api/petkit-live/${onAnotherLogin.data.id}/playlist.m3u8`,
     {headers:{Cookie:revokedCookie}})).status,401);

   activeStream='b';
   const refreshed=await call('petkit-camera',{device:feeder.id});
   assert.equal(refreshed.status,200);
   assert.notEqual(refreshed.data.src,image.data.src);
   assert.ok(refreshed.data.captured>=image.data.captured);
 }
 assert.equal((await action(feeder,{action:'switch',key:'camera',value:false})).data.confirmed,true);
 assert.equal(camera.state,'off');assert.equal((await call('petkit-camera',{device:feeder.id})).status,409);
 const disabled=await call('petkit-live/start',{device:feeder.id});
 assert.equal(disabled.status,409);
 assert.match(disabled.data.error,/相机已关闭/);
 assert.equal((await action(feeder,{action:'switch',key:'indicatorLight',value:false})).data.confirmed,true);
 assert.equal(feederLight.state,'off');
 const setting={action:'setting',key:'eatSensitivity',value:'High'};
 assert.equal((await action(feeder,{...setting,value:'Unlisted'})).status,400);
 assert.equal((await action(fountain,setting)).status,404);
 assert.equal((await action(feeder,setting)).data.confirmed,true);
 assert.equal(sensitivity.state,'High');
 assert.equal((await action(feeder,{action:'food-replenished'})).status,200);
 assert.equal((await action(feeder,{action:'play-sound'})).status,200);
 assert.equal((await action(feeder,{action:'desiccant'})).data.confirmed,true);
 assert.equal((await action(fountain,{action:'filter'})).data.confirmed,true);
 resetFilter.state='unavailable';
 assert.equal((await action(fountain,{action:'filter'})).status,409);
 for(const value of [false,true]){
   const result=await action(fountain,{action:'switch',key:'power',value});
   assert.equal(result.data.confirmed,true);
   const selected=result.data.home.devices.find(d=>d.id===fountain.id).petkit;
   assert.equal(selected.running,value);
 }
 for(const kind of ['water','clean']){
   ({data:home}=await call('petkit-care',{device:fountain.id,kind}));
   assert.ok(home.devices.find(d=>d.id===fountain.id).petkit.care[kind]>0);
 }
 assert.deepEqual(commands.filter(([url])=>url.endsWith('/button/press')).map(([,args])=>args.entity_id),
   ['button.replenished','button.sound','button.desiccant','button.filter','button.pause','button.resume']);
});

test('Petkit lists and syncs verified original highlights through the authorized HA bridge',async t=>{
 const folder=mkdtempSync(join(tmpdir(),'nesthub-highlights-api-'));
 const media=join(folder,'media'),mediaId='123456',camera='camera.fixture',day='2026-12-13';
 const originalDir=join(media,'petkit-vlog',mediaId);
 mkdirSync(originalDir,{recursive:true});
 const command=process.env.NEST_TEST_FFMPEG||'ffmpeg';
 const original=execFileSync(command,['-hide_banner','-loglevel','error','-f','lavfi','-i','color=blue:size=160x90:rate=12',
   '-t','0.5','-c:v','libx264','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1']);
 const clock=Date.parse(day+'T14:00:00+08:00'),password=randomBytes(18).toString('hex'),haToken=randomBytes(24).toString('hex');
 const clockFile=join(folder,'clock');
 const setClock=at=>{writeFileSync(clockFile+'.next',String(at));renameSync(clockFile+'.next',clockFile);};
 setClock(clock);
 const requests=[];
 const cameraEntry={entity_id:camera,device_id:'feeder',platform:'petkit',translation_key:'camera',config_entry_id:'p'};
 const extra='https://example.invalid/private-url?test=secret';
 let loaded=true,statesStatus=200,deviceOffline=false,servicesStatus=200,bridgeStatus=200,listed=[],downloadEnabled=false,listEnabled=false;
 let listDevice=mediaId,downloadDevice=mediaId,overrideDate,downloadStatus='saved',writeOriginal=false,stallSync=false,waitForList,waitForSync;
 const ha=createServer(async(req,res)=>{
   const send=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(value));};
   if(req.headers.authorization!=='Bearer '+haToken)return send(401,{});
   if(req.url==='/api/states')return send(statesStatus,[
     {entity_id:camera,state:'unavailable',attributes:{}},
     {entity_id:'switch.plan',state:deviceOffline?'unavailable':'on',attributes:{device_id:Number(mediaId),schedule:[]}},
   ]);
   if(req.url==='/api/services')return send(servicesStatus,[{domain:'nesthub_petkit',services:{
     ...(listEnabled&&{list_highlights:{}}),...(downloadEnabled&&{download_highlights:{}}),
   }}]);
   const list=req.url==='/api/services/nesthub_petkit/list_highlights?return_response';
   if(!list&&req.url!=='/api/services/nesthub_petkit/download_highlights?return_response')return send(404,{});
   const chunks=[];for await(const chunk of req)chunks.push(chunk);
   const args=JSON.parse(Buffer.concat(chunks));
   requests.push([list?'list':'sync',args]);
   if(bridgeStatus!==200)return send(bridgeStatus,{error:extra});
   if(list){
     if(waitForList)await waitForList();
     return send(200,{changed_states:[{state:extra}],service_response:{device_id:listDevice,items:listed,url:extra}});
   }
   if(stallSync)return;
   if(waitForSync)await waitForSync();
   if(writeOriginal){
     const temporary=join(originalDir,'pending.mp4');
     writeFileSync(temporary,original);
     renameSync(temporary,join(originalDir,args.day+'.mp4'));
   }
   return send(200,{service_response:{device_id:downloadDevice,day:overrideDate||args.day,status:downloadStatus,url:extra}});
 });
 websocket(ha,haToken,type=>({
   'config_entries/get':[{entry_id:'p',domain:'petkit',state:loaded?'loaded':'not_loaded'}],
   'config/area_registry/list':[],
   'config/device_registry/list':[{id:'feeder',name:'Demo feeder',model_id:'D4SH',config_entries:['p'],identifiers:[['petkit','test-feeder']]}],
   'config/entity_registry/list':[cameraEntry,{...cameraEntry,entity_id:'switch.plan',translation_key:'feeding_schedule'}],
 })[type]);
 ha.listen(0,'127.0.0.1');await once(ha,'listening');
 const preload=`import {readFileSync} from 'node:fs'; const read=Date.now,started=read();
   Date.now=()=>Number(readFileSync(${JSON.stringify(clockFile)},'utf8'))+read()-started;
   const timeout=AbortSignal.timeout.bind(AbortSignal);AbortSignal.timeout=ms=>timeout(ms===28000?700:ms);`;
 const child=spawn(process.execPath,['--import',`data:text/javascript,${encodeURIComponent(preload)}`,
   fileURLToPath(new URL('../server.mjs',import.meta.url))],{env:{...process.env,NEST_HA_APP:'0',PETKIT_MEDIA_DIR:media,
   PORT:'0',HUB_HOST:'127.0.0.1',POLL_MS:'1000',NEST_USER:'highlights-test',NEST_PASSWORD:password,DATA_DIR:folder},
   stdio:['ignore','pipe','pipe']});
 t.after(async()=>{
   if(child.exitCode===null){const exited=once(child,'exit');child.kill();await exited;}
   ha.closeAllConnections();ha.close();rmSync(folder,{recursive:true,force:true});
 });
 const [line]=await once(child.stdout,'data'),base='http://127.0.0.1:'+line.toString().trim().split(' ').at(-1);
 let session='';
 const call=async(path,body,credential=session)=>{
   const response=await fetch(`${base}/api/${path}`,{method:'POST',
     headers:{Authorization:'Bearer '+credential,'Content-Type':'application/json'},body:JSON.stringify(body)});
   return {status:response.status,data:await response.json()};
 };
 session=(await call('login',{name:'highlights-test',password})).data.token;
 assert.equal((await call('bridge',{url:`http://127.0.0.1:${ha.address().port}`,token:haToken})).status,200);
 const feeder=(await call('sync',{})).data.devices.find(item=>item.petkit?.kind==='feeder');
 assert.equal(feeder.petkit.camera.available,false);
 const options={device:feeder.id,day,calendar:true,eventPhotos:true,highlights:true};
 const disabledAuto={enabled:false,lastChecked:null,state:'waiting',saved:0};
 let summary=(await call('petkit-album',options)).data;
 assert.equal(summary.canListHighlights,false);
 assert.deepEqual(summary.autoHighlights,disabledAuto);
 assert.equal((await call('petkit-highlights',{device:feeder.id})).status,409);
 listEnabled=true;
 assert.equal((await call('petkit-album',{...options,highlights:false})).data.canListHighlights,undefined);
 assert.equal((await call('petkit-album',{...options,highlights:false})).data.autoHighlights,undefined);
 assert.equal((await call('petkit-album',{...options,eventPhotos:false})).data.canListHighlights,undefined);
 summary=(await call('petkit-album',options)).data;
 assert.equal(summary.canListHighlights,true);
 assert.equal(summary.canSyncOriginal,false);
 assert.deepEqual(summary.autoHighlights,disabledAuto);
 assert.equal(summary.selected.review,null);
 assert.deepEqual(requests,[]);

 const otherPassword=randomBytes(18).toString('hex'),salt=randomBytes(16).toString('hex'),otherName='another-highlights-test';
 const db=new DatabaseSync(join(folder,'nesthub.sqlite'));
 try{
   db.prepare('INSERT INTO users VALUES (2,?,?,?)').run(otherName,salt,scryptSync(otherPassword,salt,64).toString('hex'));
 }finally{db.close();}
 let other=(await call('login',{name:otherName,password:otherPassword})).data.token;
 assert.equal((await call('petkit-highlights',{device:feeder.id},other)).status,404);
 assert.equal((await call('petkit-highlights',{device:feeder.id},'')).status,401);
 assert.deepEqual(requests,[]);

 const dates=Array.from({length:8},(_,i)=>'2026-12-'+String(13-i).padStart(2,'0'));
 listed=dates.map((day,i)=>({day,status:i===1?'expired':'ready',url:extra,archived:true}));
 listed.push({day:'2026-02-31',status:'ready'},{day:'2026-12-14',status:'ready'},
   {day:'2026-12-01',status:'fake'},{day:dates[2],status:'unsupported'});
 assert.deepEqual((await call('petkit-highlights',{device:feeder.id,entity_id:'camera.untrusted'})).data,
   {items:dates.slice(0,7).map((day,i)=>({day,status:['ready','expired','unavailable'][i]||'ready'}))});
 assert.deepEqual(requests.at(-1),['list',{entity_id:camera}]);
 listDevice='000000';
 const mismatch=await call('petkit-highlights',{device:feeder.id});
 assert.equal(mismatch.status,502);
 assert.doesNotMatch(JSON.stringify(mismatch.data),/000000|private-url/);
 listDevice=mediaId;
 listed=Array.from({length:101},()=>({day,status:'ready'}));
 assert.equal((await call('petkit-highlights',{device:feeder.id})).status,502);
 listed=[{day,status:'ready',unknown:'x'.repeat(65*1024)}];
 assert.equal((await call('petkit-highlights',{device:feeder.id})).status,502);
 servicesStatus=401;
 summary=(await call('petkit-album',options)).data;
 assert.equal(summary.canListHighlights,false);
 assert.deepEqual(summary.autoHighlights,disabledAuto);
 assert.equal(summary.selected.review,null);
 assert.equal((await call('petkit-highlights',{device:feeder.id})).status,502);
 servicesStatus=200;
 bridgeStatus=403;
 assert.equal((await call('petkit-highlights',{device:feeder.id})).status,502);
 bridgeStatus=200;
 renameSync(media,media+'.unavailable');
 assert.equal((await call('petkit-album',options)).data.canListHighlights,false);
 assert.equal((await call('petkit-highlights',{device:feeder.id})).status,409);
 renameSync(media+'.unavailable',media);

 assert.equal((await call('petkit-highlights/sync',{device:feeder.id,day})).status,409);
 downloadEnabled=true;
 assert.equal((await call('petkit-album',options)).data.canSyncOriginal,true);
 assert.equal((await call('petkit-highlights/sync',{device:feeder.id,day:'../escape'})).status,400);
 assert.equal((await call('petkit-highlights/sync',{device:feeder.id,day:'2026-12-14'})).status,400);
 assert.equal((await call('petkit-highlights/sync',{device:feeder.id,day},other)).status,404);
 stallSync=true;
 assert.deepEqual(await call('petkit-highlights/sync',{device:feeder.id,day}),
   {status:504,data:{error:'同步结果暂未确认，请稍后刷新相册。'}});
 stallSync=false;
 for(const [status,http] of [['expired',410],['unavailable',404],['unsupported',409],['failed',502]]){
   downloadStatus=status;
   const result=await call('petkit-highlights/sync',{device:feeder.id,day});
   assert.equal(result.status,http);
   assert.doesNotMatch(JSON.stringify(result.data),/private-url/);
 }
 downloadStatus='saved';
 overrideDate=dates[1];
 assert.equal((await call('petkit-highlights/sync',{device:feeder.id,day})).status,502);
 overrideDate=undefined;
 downloadDevice='000000';
 assert.equal((await call('petkit-highlights/sync',{device:feeder.id,day})).status,502);
 downloadDevice=mediaId;
 assert.deepEqual(await call('petkit-highlights/sync',{device:feeder.id,day}),{status:202,data:{state:'pending'}});
 writeOriginal=true;
 assert.deepEqual(await call('petkit-highlights/sync',{device:feeder.id,day}),{status:200,data:{state:'ready'}});
 assert.deepEqual(requests.at(-1),['sync',{entity_id:camera,day,expected_device_id:mediaId}]);
 const beforeRepeat=requests.length;
 assert.equal((await call('petkit-highlights/sync',{device:feeder.id,day})).data.state,'ready');
 assert.equal(requests.length,beforeRepeat);
 summary=(await call('petkit-album',options)).data;
 assert.equal(summary.selected.review,'original');
 const download=await fetch(`${base}/api/petkit-media/${feeder.id}/${day}/original/download?ticket=${summary.mediaTicket}`);
 assert.equal(download.status,200);
 assert.deepEqual(Buffer.from(await download.arrayBuffer()),original);
 listed=[{day,status:'ready'},{day:dates[1],status:'expired',archived:true}];
 assert.deepEqual((await call('petkit-highlights',{device:feeder.id})).data,
   {items:[{day,status:'ready',archived:true},{day:dates[1],status:'expired'}]});

 let started,release;
 const startedList=new Promise(resolve=>{started=resolve;});
 waitForList=async()=>{started();await new Promise(resolve=>{release=resolve;});};
 const pending=call('petkit-highlights',{device:feeder.id});
 await startedList;
 assert.equal((await call('logout',{})).status,200);
 release();
 assert.equal((await pending).status,401);
 session=(await call('login',{name:'highlights-test',password})).data.token;
 loaded=false;
 assert.equal((await call('sync',{})).status,200);
 const callsBeforeRevocation=requests.length;
 assert.ok([404,409].includes((await call('petkit-highlights',{device:feeder.id})).status));
 assert.equal(requests.length,callsBeforeRevocation);

 // Restore device registration and authorize a second account while automatic services are disabled.
 waitForList=undefined;
 listEnabled=false;
 loaded=true;
 assert.equal((await call('sync',{})).status,200);
 assert.equal((await call('bridge',{url:`http://127.0.0.1:${ha.address().port}`,token:haToken},other)).status,200);
 const otherFeeder=(await call('sync',{},other)).data.devices.find(item=>item.petkit?.kind==='feeder');
 assert.notEqual(otherFeeder.id,feeder.id);
 assert.equal((await call('logout',{})).status,200);
 assert.equal((await call('logout',{},other)).status,200);

 const autoStart=requests.length;
 statesStatus=503;
 await delay(1100);
 listEnabled=true;
 deviceOffline=true;
 const autoTime=Date.parse('2026-12-14T08:00:00+08:00');
 setClock(autoTime);
 listed=[{day,status:'ready'},{day:dates[1],status:'ready'},
   {day:dates[2],status:'expired'},{day:dates[3],status:'unsupported'},{day:dates[4],status:'unavailable'}];
 await delay(1100);
 assert.equal(requests.length,autoStart,'An unavailable HA bridge never starts an automatic request');
 let syncBegun,finishSync;
 const syncing=new Promise(resolve=>{syncBegun=resolve;});
 waitForSync=()=>new Promise(resolve=>{finishSync=resolve;syncBegun(true);});
 statesStatus=200;
 assert.equal(await Promise.race([syncing,delay(8000,false,{ref:false})]),true,
   'The authorized offline device starts synchronizing without a phone session');
 session=(await call('login',{name:'highlights-test',password})).data.token;
 assert.equal((await call('petkit-highlights/sync',{device:feeder.id,day:dates[1]})).status,409);
 waitForSync=undefined;
 finishSync();
 const autoDb=new DatabaseSync(join(folder,'nesthub.sqlite'));
 try{
   const state=()=>autoDb.prepare("SELECT count(*) AS n FROM petkit_auto_highlights WHERE state='ok' AND last_checked>=?").get(autoTime).n;
   for(let i=0;i<60&&state()!==2;i++)await delay(60);
   assert.equal(state(),2,'Both accounts finish using their existing HA authorizations, without a phone session');
 }finally{autoDb.close();}
 const background=requests.slice(autoStart);
 assert.deepEqual(background.filter(([type])=>type==='sync'),
   [['sync',{entity_id:camera,day:dates[1],expected_device_id:mediaId}]]);
 assert.equal(background.filter(([type])=>type==='list').length,2);
 other=(await call('login',{name:otherName,password:otherPassword})).data.token;
 const offline=await (await fetch(base+'/api/home',{headers:{Authorization:'Bearer '+session}})).json();
 assert.equal(offline.devices.find(item=>item.id===feeder.id).status,'offline');
 const acquired=(await call('petkit-album',{...options,day:dates[1]})).data;
 assert.equal(acquired.selected.review,'original');
 assert.equal(acquired.autoHighlights.enabled,true);
 assert.equal(acquired.autoHighlights.state,'ok');
 assert.equal(acquired.autoHighlights.saved,1);
 assert.ok(acquired.autoHighlights.lastChecked>=autoTime);
 const otherAcquired=(await call('petkit-album',{...options,device:otherFeeder.id,day:dates[1]},other)).data;
 assert.equal(otherAcquired.selected.review,'original');
 assert.equal(otherAcquired.autoHighlights.saved,2);
 assert.equal(requests.length,autoStart+background.length);
});

test('device controls obey capability flags, advertised values and entity types',()=>{
 const climate={entity_id:'climate.bedroom',state:'cool',attributes:{
   supported_features:1,hvac_modes:['off','cool'],temperature:24,min_temp:18,max_temp:30,target_temp_step:0.5,
 }};
 const request=controlRequest(climate,'temperature',24.5);
 assert.equal(request.service,'set_temperature');
 assert.deepEqual(request.data,{entity_id:'climate.bedroom',temperature:24.5});
 assert.equal(request.confirmed(climate),false);
 assert.equal(request.confirmed({...climate,attributes:{...climate.attributes,temperature:24.5}}),true);
 assert.equal(controlRequest(climate,'temperature',24.25),null);
 assert.equal(controlRequest(climate,'mode','heat'),null);
 const fan={entity_id:'fan.study',state:'on',attributes:{supported_features:1|16,percentage:33}};
 assert.equal(controlRequest(fan,'speed',66).service,'set_percentage');
 assert.equal(controlRequest(fan,'power',true),null);
 assert.equal(controlRequest(fan,'power',false).service,'turn_off');
 const cover={entity_id:'cover.balcony',state:'closed',attributes:{device_class:'curtain',supported_features:1|2|4}};
 assert.equal(controlRequest(cover,'open').service,'open_cover');
 assert.equal(controlRequest(cover,'stop'),null);
 assert.deepEqual(listControls({...cover,attributes:{...cover.attributes,device_class:'garage'}}),[]);
 assert.deepEqual(listControls({entity_id:'lock.front_door',state:'locked'}),[]);
 const climateView=discover({
   configEntries:[{entry_id:'x',domain:'xiaomi_home',state:'loaded'}],
   devices:[{id:'air',name:'卧室空调',config_entries:['x']}],areas:[],
   entities:[{device_id:'air',entity_id:climate.entity_id,platform:'xiaomi_home',config_entry_id:'x'}],
   temperatureUnit:'°C',
 },new Map([[climate.entity_id,{...climate,attributes:{...climate.attributes,current_temperature:26,current_humidity:55}}]]));
 assert.deepEqual(climateView.devices[0].readings.slice(1).map(r=>[r.name,r.value]),[
   ['当前温度','26 °C'],['当前湿度','55 %'],
 ]);
});

test('Roborock only associates unlinked docks with one matching vacuum in the same loaded integration',()=>{
 const source={entry_id:'rr',domain:'roborock',state:'loaded'};
 const other={...source,entry_id:'other'};
 const xiaomi={entry_id:'xm',domain:'xiaomi_home',state:'loaded'};
 function device(id,identifier,entry=source){
   return {id,name:id,config_entries:[entry.entry_id],identifiers:[[entry.domain,identifier]]};
 }
 const vacuum=device('vacuum','synthetic_robot');
 const dock=device('dock','synthetic_robot_dock');
 const vacuumEntity={device_id:vacuum.id,entity_id:'vacuum.sample',platform:'roborock',config_entry_id:'rr'};
 const dockEntity={device_id:dock.id,entity_id:'switch.sample_mop',platform:'roborock',config_entry_id:'rr',translation_key:'mop_washing'};
 const states=new Map([['vacuum.sample',{entity_id:vacuumEntity.entity_id,state:'docked',attributes:{supported_features:8192}}],
   ['switch.sample_mop',{entity_id:dockEntity.entity_id,state:'off',attributes:{}}]]);
 const profile=(devices,entities=[vacuumEntity,dockEntity],configEntries=[source,other,xiaomi])=>
   discover({devices,entities,configEntries,areas:[]},states).devices;
 const linked=profile([vacuum,dock]);
 const robot=linked.find(row=>row.name==='vacuum'),station=linked.find(row=>row.name==='dock');
 assert.deepEqual(robot.roborock.dockKeys,['roborock:synthetic_robot_dock']);
 assert.equal(station.roborock.kind,'dock');
 assert.deepEqual(station.controls[0].roborockControl,{kind:'dock',key:'mop_washing',activity:'vacuum.sample'});
 const invalidCases=[
   profile([vacuum,device('dock','synthetic_robot_dock',other)]),
   profile([vacuum,device('dock','synthetic_robot_dock',xiaomi)]),
   profile([device('vacuum','synthetic_robot',xiaomi),dock]),
   profile([vacuum,device('dock','synthetic_robot_dock_extra')]),
   profile([vacuum,dock],undefined,[{...source,state:'not_loaded'}]),
   profile([vacuum,dock],[vacuumEntity,{...dockEntity,translation_key:'child_lock'}]),
   profile([vacuum,dock],[vacuumEntity,{...dockEntity,config_entry_id:'other'}]),
   profile([vacuum,dock,device('duplicate','synthetic_robot')]),
   profile([vacuum,dock,device('duplicate_dock','synthetic_robot_dock')]),
   profile([vacuum,dock],[vacuumEntity,{...vacuumEntity,entity_id:'vacuum.second'},dockEntity]),
 ];
 for(const rows of invalidCases){
   assert.ok(rows.every(row=>!row.roborock?.dockKeys?.length&&row.roborock?.kind!=='dock'));
   assert.ok(rows.every(row=>!row.controls.some(group=>group.entity===dockEntity.entity_id)));
 }
 const explicit=profile([vacuum,{...device('dock','other_valid_id'),via_device_id:vacuum.id}]);
 assert.deepEqual(explicit.find(row=>row.name==='vacuum').roborock.dockKeys,['roborock:other_valid_id']);
});

test('discovery and sync verify Roborock maps and controls and record reported device task ends',async t=>{
 const folder=mkdtempSync(join(tmpdir(),'nesthub-roborock-'));
 const password=randomBytes(18).toString('hex'),secret=randomBytes(24).toString('hex');
 const source={entry_id:'rr',domain:'roborock',state:'loaded'};
 const xiaomiSource={entry_id:'mi',domain:'xiaomi_home',state:'loaded'};
 const devices=[
   {id:'p20',name:'P20 Pro',model:'P20 Pro',identifiers:[['roborock','robot']]},
   {id:'dock',name:'基座',identifiers:[['roborock','robot_dock']]},
   {id:'z1',name:'Z1',model:'roborock.wm.example',identifiers:[['roborock','washer']]},
 ].map(device=>({...device,config_entries:[source.entry_id]}));
 devices.push({id:'mivac',name:'演示米家扫地机',model:'mijia.vacuum.c101za',config_entries:[xiaomiSource.entry_id],
   identifiers:[['xiaomi_home','demo_robot']]});
 const entities=[],states=new Map(),commands=[];
 function add(device_id,entity_id,translation_key,state,attributes={},original_name='',entity_category){
   entities.push({device_id,entity_id,translation_key,original_name,entity_category,platform:'roborock',config_entry_id:source.entry_id});
   states.set(entity_id,{entity_id,state,attributes});
 }
 add('p20','vacuum.p20','roborock','docked',{supported_features:8192|4|8|16|32|512|1024,fan_speed:'quiet',fan_speed_list:['quiet','turbo']});
 add('p20','sensor.p20_end','last_clean_end',new Date(Date.now()-60000).toISOString(),{device_class:'timestamp'});
 add('p20','sensor.p20_charge',null,'78',{device_class:'battery',unit_of_measurement:'%'});
 add('p20','sensor.p20_area','cleaning_area','32',{unit_of_measurement:'m²'});
 add('p20','image.upper',null,'2026-11-22T09:05:00Z',{entity_picture:'/api/image_proxy/image.upper?token=private'},'楼上');
 add('p20','image.lower',null,'2026-11-22T09:00:00Z',{},'一楼');
 add('p20','select.selected_map','selected_map','一楼',{options:['一楼','楼上']},'地图','config');
 add('p20','time.p20_dnd','dnd_start_time','22:00:00',{},'勿扰开始','config');
 add('dock','binary_sensor.tank','clean_box_empty','on');
 add('dock','switch.mop_drying','mop_drying','off');
 add('z1','sensor.z1_state','zeo_state','rinsing');
 add('z1','sensor.z1_minutes','washing_left','38',{unit_of_measurement:'min'});
 add('z1','select.z1_mode','mode','wash_and_dry');
 add('z1','select.z1_program','program','mixing',{options:['mixing','quick']},'程序','config');
 add('z1','binary_sensor.z1_detergent','detergent_empty','on');
 add('z1','button.z1_start','start','unknown');
 add('z1','button.z1_pause','pause','unknown');
 add('z1','button.z1_shutdown','shutdown','unknown');
 add('z1','button.z1_diag','emergency','unknown',{},'内部诊断','diagnostic');
 const sweepEntity='event.demo_sweep',mopEntity='event.demo_mop_wash';
 for(const [entity_id,unique_id,state,attributes] of [
   ['vacuum.demo_mivac','xiaomi_home.mijia_demo_c101za','docked',{supported_features:8192}],
   [sweepEntity,'xiaomi_home.mijia_demo_c101za_sweep_complete_e_2_1','unknown',{event_types:['清扫完成']}],
   [mopEntity,'xiaomi_home.mijia_demo_c101za_mop_wash_complete_e_2_4','unknown',{event_types:['洗拖布完成']}],
 ]){
   entities.push({device_id:'mivac',entity_id,unique_id,platform:'xiaomi_home',config_entry_id:xiaomiSource.entry_id});
   states.set(entity_id,{entity_id,state,attributes});
 }
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jL7sAAAAASUVORK5CYII=','base64');
 const priorStart=Date.now()-24*60*60000;
 const occurred=(entity_id,state,at)=>({entity_id,state,last_changed:new Date(at).toISOString()});
 const cycleHistory=Array.from({length:11},(_,index)=>{
   const at=priorStart+index*60*60000;
   return ['standby','under_delay_start','washing','rinsing','spinning','done','aftercare','off'].map((state,step)=>
     occurred('sensor.z1_state',state,at+step*60000));
 }).flat();
 let historyQuery;
 let mapResponseType='image/png';
 let washerStart='missing';
 const washerStartPath='/api/services/nesthub_roborock/start_washer';
 const ha=createServer(async(req,res)=>{
   const json=(status,data)=>res.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify(data));
   if(req.headers.authorization!=='Bearer '+secret)return json(401,{});
   if(req.url==='/api/states')return json(200,[...states.values()]);
   if(req.url==='/api/services')return json(200,washerStart==='missing'?[]:[
     {domain:'nesthub_roborock',services:{start_washer:{}}}
   ]);
   if(req.url.startsWith('/api/history/period/')){
     historyQuery=new URL(req.url,'http://localhost').searchParams;
     return json(200,[cycleHistory,[occurred('select.z1_program','quick',priorStart)],
       [occurred('select.z1_mode','wash',priorStart)]]);
   }
   if(req.url.startsWith('/api/states/')){
     const state=states.get(req.url.slice('/api/states/'.length));
     return json(state?200:404,state||{});
   }
   if(req.url==='/api/image_proxy/image.lower')return res.writeHead(200,{'Content-Type':mapResponseType}).end(png);
   if(req.url.startsWith('/api/services/')){
     const chunks=[];
     for await(const chunk of req)chunks.push(chunk);
     const body=JSON.parse(Buffer.concat(chunks));
     commands.push([req.url,body]);
     if(req.url===washerStartPath){
       if(washerStart==='missing')return res.writeHead(400,{'Content-Type':'text/plain'}).end('400: Bad Request');
       if(washerStart==='reject')return json(400,{message:'Private diagnostic'});
       if(washerStart==='error')return json(500,{message:'Private diagnostic'});
       if(washerStart==='delayed')setTimeout(()=>{states.get('sensor.z1_state').state='washing';},250).unref();
       return json(200,[]);
     }
     const robotStates={'/api/services/vacuum/start':'cleaning','/api/services/vacuum/pause':'paused',
       '/api/services/vacuum/return_to_base':'docked','/api/services/vacuum/clean_spot':'cleaning','/api/services/vacuum/stop':'idle'};
     if(Object.hasOwn(robotStates,req.url))states.get('vacuum.p20').state=robotStates[req.url];
     if(req.url==='/api/services/vacuum/set_fan_speed')states.get(body.entity_id).attributes.fan_speed=body.fan_speed;
     if(req.url==='/api/services/time/set_value')states.get(body.entity_id).state=body.time;
     if(req.url==='/api/services/switch/turn_on')states.get(body.entity_id).state='on';
     if(req.url==='/api/services/select/select_option')states.get(body.entity_id).state=body.option;
     if(req.url==='/api/services/button/press'){
       const washerStates={'button.z1_start':'washing','button.z1_pause':'paused','button.z1_shutdown':'standby'};
       if(Object.hasOwn(washerStates,body.entity_id))states.get('sensor.z1_state').state=washerStates[body.entity_id];
     }
     return json(200,[]);
   }
   return json(404,{});
 });
 websocket(ha,secret,type=>({'config_entries/get':[source,xiaomiSource],'config/area_registry/list':[],
   'config/device_registry/list':devices,'config/entity_registry/list':entities})[type]);
 ha.listen(0,'127.0.0.1');await once(ha,'listening');
 t.after(()=>{ha.closeAllConnections();ha.close();});
 const child=spawn(process.execPath,[fileURLToPath(new URL('../server.mjs',import.meta.url))],{
   env:{...process.env,PORT:'0',HUB_HOST:'127.0.0.1',NEST_USER:'owner',NEST_PASSWORD:password,DATA_DIR:folder,POLL_MS:'300000'},stdio:['ignore','pipe','pipe'],
 });
 t.after(()=>child.kill());
 const [line]=await once(child.stdout,'data');
 const base='http://127.0.0.1:'+line.toString().trim().split(' ').pop();
 async function call(path,payload,token=''){
   const res=await fetch(base+'/api/'+path,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
     body:JSON.stringify(payload)});
   return {status:res.status,data:await res.json()};
 }
 const {data:{token}}=await call('login',{name:'owner',password});
 assert.equal((await call('bridge',{url:'http://127.0.0.1:'+ha.address().port,token:secret},token)).status,200);
 const {data:home}=await call('sync',{},token);
 const taskEnds=home=>home.events.filter(event=>event.kind==='task_end');
 const robot=home.devices.find(d=>d.name==='P20 Pro'),washer=home.devices.find(d=>d.name==='Z1'),dock=home.devices.find(d=>d.name==='基座');
 assert.deepEqual(taskEnds(home),[]);
 assert.equal(robot.roborock.map.entity,'image.lower');
 assert.equal(robot.roborock.map.name,'一楼');
 assert.deepEqual(robot.roborock.battery,{value:'78',unit:'%'});
 assert.deepEqual(robot.roborock.dockKeys,['roborock:robot_dock']);
 assert.ok(home.rules.some(rule=>rule.label==='清水箱缺水'&&rule.active));
 assert.equal(washer.roborock.kind,'washer');
 assert.equal(washer.roborock.activity,'rinsing');
 assert.deepEqual(washer.roborock.remaining,{value:'38',unit:'min'});
 const getWasherHistory=async()=>{
   const res=await fetch(base+'/api/home',{headers:{Authorization:'Bearer '+token}});
   return (await res.json()).devices.find(d=>d.id===washer.id).roborock.history;
 };
 let history;
 for(let attempt=0;attempt<30;attempt++){
   history=await getWasherHistory();
   if(history.before)break;
   await delay(20);
 }
 assert.equal(historyQuery.get('filter_entity_id'),'sensor.z1_state,select.z1_mode,select.z1_program');
 assert.equal(history.rows.length,10);
 assert.deepEqual(history.rows[0].settings,{mode:'wash_and_dry',program:'mixing'});
 assert.deepEqual(history.rows[1],{
   startedAt:priorStart+(10*60+2)*60000,startKnown:true,endedAt:priorStart+(10*60+5)*60000,
   result:'completed',settings:{program:'quick',mode:'wash'},
 });
 const older={device:washer.id,before:history.before};
 assert.equal((await call('washer-history',older)).status,401);
 assert.equal((await call('washer-history',{...older,device:robot.id},token)).status,404);
 const archive=await call('washer-history',older,token);
 assert.equal(archive.data.rows.length,2);
 assert.equal(archive.data.rows.at(-1).startedAt,priorStart+2*60000);
 assert.equal(archive.data.before,null);
 assert.equal('washer' in washer,false);
 assert.equal(dock.roborock.kind,'dock');
 assert.deepEqual(washer.controls.map(c=>[c.entity,c.operations[0].enabled]),[
   ['select.z1_program',false],['button.z1_start',false],['button.z1_pause',true],['button.z1_shutdown',true],
 ]);
 assert.ok(!JSON.stringify(home).includes('roborockControl'));
 assert.ok(!JSON.stringify(home).includes('token=private'));
 assert.equal((await call('device-map',{device:robot.id})).status,401);
 assert.equal((await call('device-map',{device:washer.id},token)).status,404);
 assert.equal((await call('device-map',{device:robot.id},token)).data.src,'data:image/png;base64,'+png.toString('base64'));
 mapResponseType='text/html';
 assert.equal((await call('device-map',{device:robot.id},token)).status,502);
 const robotCommand={device:robot.id,entity:'vacuum.p20'};
 const operate=(control,value)=>call('control',{...robotCommand,control,value},token);
 const set=(device,entity,control,value)=>call('control',{device:device.id,entity,control,value},token);
 assert.equal((await operate('pause')).status,409);
 assert.equal((await operate('start')).data.confirmed,true);
 assert.equal((await operate('start')).status,409);
 assert.equal((await set(dock,'switch.mop_drying','power',true)).status,409);
 assert.equal((await set(robot,'switch.mop_drying','power',true)).status,404);
 const paused=await operate('pause');
 assert.equal(paused.data.confirmed,true);
 assert.equal(paused.data.home.devices.find(d=>d.id===robot.id).roborock.activity,'paused');
 assert.equal((await operate('dock')).data.confirmed,true);
 assert.equal((await operate('suction','arbitrary')).status,400);
 assert.equal((await operate('suction','turbo')).data.confirmed,true);
 assert.equal((await set(robot,'time.p20_dnd','value','26:30')).status,400);
 assert.equal((await set(robot,'time.p20_dnd','value','23:30')).data.confirmed,true);
 assert.equal((await set(dock,'switch.mop_drying','power',true)).data.confirmed,true);
 assert.equal((await operate('locate')).data.confirmed,false);
 assert.equal((await operate('spot')).data.confirmed,true);
 assert.equal((await operate('stop')).data.confirmed,true);
 assert.equal((await set(washer,'button.z1_start','press')).status,409);
 assert.equal((await set(washer,'button.z1_diag','press')).status,404);
 assert.equal((await set(washer,'button.z1_pause','press')).data.confirmed,true);
 assert.equal((await set(washer,'button.z1_start','press')).data.confirmed,true);
 assert.equal((await set(washer,'button.z1_pause','press')).data.confirmed,true);
 states.get('sensor.z1_state').state='standby';
 const changedStart=await set(washer,'button.z1_start','press');
 assert.equal(changedStart.status,409);
 assert.match(changedStart.data.error,/状态已变化/);
 assert.equal((await call('sync',{},token)).status,200);
 assert.equal((await set(washer,'select.z1_program','option','quick')).data.confirmed,true);
 const missingStart=await set(washer,'button.z1_start','press');
 assert.equal(missingStart.status,409);
 assert.match(missingStart.data.error,/启用「栖家 · 石头洗护启动」集成/);
 washerStart='reject';
 const rejectedStart=await set(washer,'button.z1_start','press');
 assert.equal(rejectedStart.status,409);
 assert.match(rejectedStart.data.error,/已开机待机及洗护参数/);
 washerStart='error';
 const uncertainStart=await set(washer,'button.z1_start','press');
 assert.equal(uncertainStart.status,502);
 assert.match(uncertainStart.data.error,/未能确认洗护启动指令的下发结果/);
 washerStart='waiting';
 const unconfirmed=await set(washer,'button.z1_start','press');
 assert.equal(unconfirmed.status,200);
 assert.equal(unconfirmed.data.confirmed,false);
 assert.equal(unconfirmed.data.home.devices.find(d=>d.id===washer.id).roborock.activity,'standby');
 washerStart='delayed';
 const delayed=await set(washer,'button.z1_start','press');
 assert.equal(delayed.status,200);
 assert.equal(delayed.data.confirmed,true);
 assert.equal(delayed.data.home.devices.find(d=>d.id===washer.id).roborock.activity,'washing');
 assert.equal((await set(washer,'button.z1_shutdown','press')).data.confirmed,true);
 const stopped=(await getWasherHistory()).rows[0];
 assert.equal(stopped.result,'unconfirmed');
 assert.equal(stopped.settings.program,'quick');
 assert.deepEqual(commands,[
   ['/api/services/vacuum/start',{entity_id:'vacuum.p20'}],
   ['/api/services/vacuum/pause',{entity_id:'vacuum.p20'}],
   ['/api/services/vacuum/return_to_base',{entity_id:'vacuum.p20'}],
   ['/api/services/vacuum/set_fan_speed',{entity_id:'vacuum.p20',fan_speed:'turbo'}],
   ['/api/services/time/set_value',{entity_id:'time.p20_dnd',time:'23:30:00'}],
   ['/api/services/switch/turn_on',{entity_id:'switch.mop_drying'}],
   ['/api/services/vacuum/locate',{entity_id:'vacuum.p20'}],
   ['/api/services/vacuum/clean_spot',{entity_id:'vacuum.p20'}],
   ['/api/services/vacuum/stop',{entity_id:'vacuum.p20'}],
   ['/api/services/button/press',{entity_id:'button.z1_pause'}],
   ['/api/services/button/press',{entity_id:'button.z1_start'}],
   ['/api/services/button/press',{entity_id:'button.z1_pause'}],
   ['/api/services/select/select_option',{entity_id:'select.z1_program',option:'quick'}],
   ...Array.from({length:5},()=>[washerStartPath,{entity_id:'button.z1_start'}]),
   ['/api/services/button/press',{entity_id:'button.z1_shutdown'}],
 ]);

 const sync=async()=>{
   const {status,data}=await call('sync',{},token);
   assert.equal(status,200);
   return data;
 };
 // The preceding pauses, manual docking, and shutdown did not confirm a completion.
 assert.deepEqual(taskEnds(await sync()),[]);
 await delay(2);
 const washStarted=Date.now();
 states.set('sensor.z1_state',{...occurred('sensor.z1_state','washing',washStarted),attributes:{}});
 await sync();
 await delay(2);
 const washEnded=Date.now();
 states.set('sensor.z1_state',{...occurred('sensor.z1_state','done',washEnded),attributes:{}});
 assert.deepEqual(taskEnds(await sync()).map(({title,time})=>[title,time]),[['Z1 · 洗护已完成',washEnded]]);

 await delay(2);
 const cleanEnded=Date.now();
 states.set('sensor.z1_state',{...occurred('sensor.z1_state','cloth_ready',cleanEnded),attributes:{}});
 states.get('vacuum.p20').state='docked';
 states.get('sensor.p20_end').state=new Date(cleanEnded).toISOString();
 const completed=taskEnds(await sync());
 assert.deepEqual(completed.map(({title,time})=>[title,time]),[
   ['P20 Pro · 清扫已结束',cleanEnded],['Z1 · 洗护已完成',washEnded],
 ]);
 assert.deepEqual(taskEnds(await sync()),completed);
 const get=async path=>{
   const response=await fetch(base+'/api/'+path,{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(6000)});
   assert.equal(response.status,200);
   return response.json();
 };
 assert.deepEqual(taskEnds(await get('home')),completed);
 await delay(2);
 const reportXiaomi=(entity,eventType)=>{
   const at=Date.now();
   const item=states.get(entity);
   item.state=new Date(at).toISOString();
   item.attributes.event_type=eventType;
   return at;
 };
 reportXiaomi(mopEntity,'洗拖布完成');
 assert.deepEqual(taskEnds(await sync()),completed);
 await delay(2);
 const sweepEnded=reportXiaomi(sweepEntity,'清扫完成');
 const xiaomiCompleted=taskEnds(await sync());
 assert.deepEqual(xiaomiCompleted.map(({title,time})=>[title,time]),[
   ['演示米家扫地机 · 清扫已完成',sweepEnded],['P20 Pro · 清扫已结束',cleanEnded],['Z1 · 洗护已完成',washEnded],
 ]);
 assert.deepEqual(taskEnds(await sync()),xiaomiCompleted);
 assert.deepEqual(taskEnds(await get('updates?after=0')),[]);

 const completionSummary=async ids=>{
   assert.equal((await call('voice/settings',{devices:ids},token)).status,200);
   const {status,data}=await call('voice/command',{text:'最近有哪些设备完成了工作'},token);
   assert.equal(status,200);
   return data.reply;
 };
 const authorizedReply=await completionSummary([washer.id]);
 assert.match(authorizedReply,/Z1.*洗护已完成/);
 assert.doesNotMatch(authorizedReply,/P20 Pro/);
 const fullReply=await completionSummary([washer.id,robot.id]);
 assert.match(fullReply,/P20 Pro.*清扫已结束/);
 assert.match(fullReply,/Z1.*洗护已完成/);
 assert.doesNotMatch(fullReply,/演示米家扫地机/);
 states.get('sensor.z1_state').state='standby';
 await sync();
 const beforeVoiceStart=commands.length;
 const pendingVoiceStart=await call('voice/command',{text:'启动洗衣机'},token);
 assert.equal(pendingVoiceStart.status,200);
 assert.equal(pendingVoiceStart.data.followUp,true);
 assert.match(pendingVoiceStart.data.reply,/舱门已关紧/);
 assert.equal(commands.length,beforeVoiceStart);
 const acceptedVoiceStart=await call('voice/command',{text:'确认执行',followUp:true},token);
 assert.equal(acceptedVoiceStart.status,200);
 assert.match(acceptedVoiceStart.data.reply,/启动洗护.*设备状态已更新/);
 assert.deepEqual(commands.slice(beforeVoiceStart),[[washerStartPath,{entity_id:'button.z1_start'}]]);
 states.get('vacuum.p20').state='unavailable';
 assert.equal((await operate('start')).status,409);
});

test('washer history survives restarts and reconciles late Recorder transitions with local observations',async t=>{
 const folder=mkdtempSync(join(tmpdir(),'nesthub-washer-'));
 const file=join(folder,'history.sqlite');
 let db=new DatabaseSync(file);
 t.after(()=>{db.close();rmSync(folder,{recursive:true,force:true});});
 db.exec('CREATE TABLE devices(id INTEGER PRIMARY KEY); INSERT INTO devices VALUES(1)');
 let history=createWasherHistory(db);
 const now=Date.now(), start=now-7*60000, finish=now-2*60000;
 const entities={activity:'sensor.washer_state',program:'select.washer_program'};
 const row=(entity_id,state,at)=>({entity_id,state,last_changed:new Date(at).toISOString()});
 function observe(state,at,program='mixing'){
   const rows=[row(entities.activity,state,at),row(entities.program,program,at)];
   history.observe(1,entities,new Map(rows.map(item=>[item.entity_id,item])),at);
 }
 observe('standby',start-60000);
 observe('washing',start);
 observe('paused',start+60000);
 observe('unavailable',start+2*60000);
 await history.backfill(1,entities,async()=>null,()=>true,now-60000);
 assert.equal(history.page(1).rows[0].result,'running');
 observe('standby',now-60000,'quick');
 assert.equal(history.page(1).rows[0].result,'unconfirmed');
 db.close();
 db=new DatabaseSync(file);
 history=createWasherHistory(db);
 assert.equal(history.page(1).rows[0].settings.program,'mixing');
 const recorder=async()=>[[row(entities.activity,'washing',start),row(entities.activity,'spinning',finish-30000),
   row(entities.activity,'done',finish),row(entities.activity,'aftercare',finish+30000)],
   [row(entities.program,'standard',start-60000)]];
 await history.backfill(1,entities,recorder,()=>true,now);
 await history.backfill(1,entities,recorder,()=>true,now+60000);
 assert.deepEqual(history.page(1),{before:null,rows:[{
   startedAt:start,startKnown:true,endedAt:finish,result:'completed',settings:{program:'standard'},
 }]});
});

test('the shared Android page groups devices, opens brand authorization in settings and updates controls',async()=>{
 const elements=new Map(['#app','nav','.toast'].map(id=>[id,{innerHTML:'',querySelector:()=>null,querySelectorAll:()=>[]}]));
 const listeners=new Map(), requests=[];
 const app=elements.get('#app');
 const emailCard={dataset:{},isConnected:true,querySelector:()=>({}),replaceWith(){}};
 app.querySelector=selector=>selector==='[data-alert-email]'&&app.innerHTML.includes('data-alert-email')?emailCard:null;
 const power={key:'power',label:'电源',kind:'power',value:false,canTurnOn:true,canTurnOff:true};
 const group={entity:'switch.test',name:'主开关',available:true,operations:[power]};
 const dock={id:9,key:'roborock:sample-dock',name:'测试基座',image:'vacuum',source:'roborock',status:'online',roborock:{kind:'dock'},
   controls:[{entity:'switch.dryer',available:true,operations:[{...power,label:'烘干拖布',enabled:true}]}]};
 const robot={id:8,name:'测试机器人',brand:'石头 Roborock',image:'vacuum',source:'roborock',status:'online',
   roborock:{kind:'vacuum',activity:'docked',dockKeys:[dock.key]},controls:[{entity:'vacuum.test',available:true,operations:[
     {key:'start',label:'开始清扫',kind:'action',enabled:true},
     {key:'suction',label:'吸力档位',kind:'choice',choices:['quiet','turbo'],value:'quiet',enabled:true},
   ]}]};
 const washerButton={key:'press',label:'启动洗护',kind:'action',enabled:true,confirm:'确认已关好舱门？'};
 const record={startedAt:120000,startKnown:true,endedAt:360000,result:'completed',settings:{program:'quick',temperature:'40'}};
 const history={available:true,rows:[record],before:record.startedAt};
 const washer={id:10,name:'测试洗衣机',model:'roborock.wm.a141',image:'washer',source:'roborock',status:'online',roborock:{kind:'washer',activity:'standby',history},
   controls:[{entity:'button.start',available:true,operations:[washerButton]}]};
 const pets=[{id:11,name:'测试喂食器',source:'petkit',image:'feeder'},{id:12,name:'测试猫砂盆',source:'neakasa',image:'litter'}];
 const home={bridge:{last_ok:1},haUi:'https://demo.example',
   devices:[{id:7,name:'测试插座',model:'cuco.plug.v3',source:'xiaomi_home',image:'plug',controls:[group]},robot,dock,washer,...pets],
   rules:[],events:[],sync:{},sources:[]};
 let activeHome={...home,devices:[]},openedBrand,scrolledToAuthorization=false;
 const window={
   scrollY:0,
   addEventListener(){},
   scrollTo(_x,y){this.scrollY=y;},
   NestAndroid:{
     account:()=> 'qa',
     pushStatus:()=> '通知已开启',
     openIntegration:(...args)=>{openedBrand=args;},
     request(id,path,method,raw){
       const input=JSON.parse(raw);
       requests.push({path,method,input});
       queueMicrotask(()=>{
         if(path==='alert-email'){
           window.nestReply(id,200,{email:'demo@example.test',configured:true,lastStatus:'',lastAt:null});
         }else if(path==='control'){
           if(input.device===7)power.value=input.value;
           window.nestReply(id,200,{home:structuredClone(home),confirmed:true});
         }else if(path==='washer-history'){
           window.nestReply(id,200,{rows:[{...record,startedAt:60000,settings:{program:'wool'}}],before:null});
         }else window.nestReply(id,200,structuredClone(activeHome));
       });
     },
   },
 };
 elements.set('.voice-controls', {});
 const classes=new Set();
 app.classList = {toggle(key,visible){if(visible)classes.add(key);else classes.delete(key);}};
 function checkNavigation(name){
   const menu=elements.get('nav');
   assert.equal(menu.hidden,false);
   assert.ok(classes.has('has-navigation'));
   assert.equal(classes.has('has-voice-controls'),name==='总览');
   assert.equal(elements.get('.voice-controls').hidden,name!=='总览');
   assert.deepEqual(Array.from(menu.innerHTML.matchAll(/data-tab="([^"]+)"/g),row=>row[1]),['总览','设备','记录','设置']);
   const selected=Array.from(menu.innerHTML.matchAll(/data-tab="([^"]+)"[^>]*aria-current="page"/g),row=>row[1]);
   assert.deepEqual(selected,[name]);
 }
 let confirmAnswer=false;
 const context=createContext({window,URL,AbortController,location:{protocol:'https:'},confirm:()=>confirmAnswer,document:{
   hidden:false,activeElement:null,documentElement:{dataset:{}},querySelectorAll:()=>[],
   querySelector:key=>key==='meta[name="theme-color"]'?{}:elements.get(key),
   body:{append(){}},createElement:()=>({}),
   getElementById:id=> app.innerHTML.includes('id="'+id+'"')?{
     focus(){},scrollIntoView(){scrolledToAuthorization=true;},
   }:null,
   addEventListener:(type,listener)=>listeners.set(type,listener),
 },setTimeout(){},clearTimeout(){},setInterval(){}});
 const click=(dataset,attributes=[])=>listeners.get('click')({target:{
   closest:()=>({type:'button',dataset,hasAttribute:name=>attributes.includes(name)}),
 }});
 const page=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 for(const [,script] of page.matchAll(/<script src="([^"]+)"><\/script>/g))
   runInContext(readFileSync(new URL('../public/'+script,import.meta.url),'utf8'),context);
 await setImmediate();
 checkNavigation('总览');
 assert.match(app.innerHTML,/data-tab="设置" data-brands>连接品牌/);
 await click({tab:'设置'},['data-brands']);
 checkNavigation('设置');
 await setImmediate();
 assert.deepEqual(requests.at(-1),{path:'alert-email',method:'GET',input:{}});
 assert.match(emailCard.innerHTML,/d\*\*\*@example\.test/);
 assert.doesNotMatch(emailCard.innerHTML,/demo@example/);
 assert.ok(scrolledToAuthorization);
 assert.equal(Array.from(app.innerHTML.matchAll(/data-authorize=/g)).length,4);
 await click({authorize:'roborock'});
 assert.deepEqual(openedBrand,['roborock','https://demo.example']);

 activeHome=home;
 await runInContext('refresh()',context);
 activeHome={...home,devices:[...home.devices.map(d=>d.id===10?{...d,roborock:{...d.roborock,activity:'washing'}}:d),
   {id:13,name:'隐藏设备',model:'xiaomi.heater.ma8',source:'xiaomi_home',image:'heater',status:'offline',hidden:true}],
   rules:[{device:7,label:'测试告警甲',active:true,available:true},{device:7,label:'测试告警乙',active:true,available:true},
     {device:13,label:'隐藏设备告警',active:true,available:true}],
   events:[{id:1,kind:'task_end',title:'测试机器人 · 清扫已结束',time:360000,message:'扫地机已上报本次清扫的结束时间。'}]};
 await runInContext('refresh()',context);
 await click({tab:'总览'});
 assert.ok(app.innerHTML.includes('assets/products/roborock-z1.jpg'));
 assert.ok(app.innerHTML.includes('assets/products/xiaomi-plug-3.jpg'));
 assert.match(app.innerHTML,/2 台待处理/);
 assert.match(app.innerHTML,/需要处理.*正在工作/);
 assert.match(app.innerHTML,/测试告警甲/);
 assert.match(app.innerHTML,/测试告警乙/);
 assert.match(app.innerHTML,/隐藏设备告警/);
 assert.match(app.innerHTML,/最近动态.*测试机器人 · 清扫已结束/);
 assert.equal(Array.from(app.innerHTML.matchAll(/data-device="7"/g)).length,1);
 runInContext('refreshFailed=true;draw()',context);
 assert.match(app.innerHTML,/状态暂不可确认/);
 assert.doesNotMatch(app.innerHTML,/正在工作/);
 assert.match(app.innerHTML,/测试告警乙/);
 runInContext('refreshFailed=false;draw()',context);
 window.scrollY=321;
 await click({device:'7'});
 checkNavigation('设备');
 assert.match(app.innerHTML,/返回总览/);
 assert.match(app.innerHTML,/测试告警乙/);
 assert.equal(window.scrollY,0);
 await click({},['data-back']);
 checkNavigation('总览');
 assert.match(app.innerHTML,/最近动态/);
 assert.equal(window.scrollY,321);
 await click({device:'7'});
 assert.equal(window.nestBack(),true);
 assert.equal(window.scrollY,321);
 await click({device:'7'});
 await click({tab:'设备'});
 await click({device:'7'});
 assert.match(app.innerHTML,/返回设备/);
 await click({},['data-back']);
 assert.ok(app.innerHTML.includes('assets/products/xiaomi-heater-ma8.jpg'));
 activeHome=home;
 await runInContext('refresh()',context);
 assert.doesNotMatch(app.innerHTML,/data-authorize=|石头 Roborock/);
 await click({tab:'记录'});
 checkNavigation('记录');
 await click({tab:'设备'});
 checkNavigation('设备');
 await click({filter:'pets'});
 assert.match(app.innerHTML,/data-filter="pets" aria-pressed="true"/);
 assert.deepEqual(Array.from(app.innerHTML.matchAll(/data-device="(\d+)"/g),match=>Number(match[1])),[11,12]);

 await click({device:'7'});
 assert.match(app.innerHTML,/aria-pressed="false"/);
 await click({target:'7',controlEntity:'switch.test',control:'power',value:'true'},['data-control','data-value']);
 assert.deepEqual(requests.at(-1),{
   path:'control',method:'POST',input:{device:7,entity:'switch.test',control:'power',value:true},
 });
 assert.match(app.innerHTML,/aria-pressed="true"/);
 assert.match(elements.get('.toast').textContent,/状态已更新/);
 group.available=false;
 await runInContext('refresh()',context);
 assert.match(app.innerHTML,/aria-pressed="true" disabled>不可用/);

 await click({device:'8'});
 assert.match(app.innerHTML,/清扫地图/);
 assert.match(app.innerHTML,/<p class="sub">石头<\/p>/);
 assert.match(app.innerHTML,/启动清扫/);
 assert.match(app.innerHTML,/<option value="quiet" selected>安静<\/option>/);
 assert.match(app.innerHTML,/data-control-entity="switch.dryer" data-target="9"/);
 await click({target:'9',controlEntity:'switch.dryer',control:'power',value:'true'},['data-control','data-value']);
 assert.deepEqual(requests.at(-1).input,{device:9,entity:'switch.dryer',control:'power',value:true});
 await click({device:'10'});
 assert.match(app.innerHTML,/data-control-confirm="确认已关好舱门？"/);
 assert.match(app.innerHTML,/洗护记录/);
 assert.match(app.innerHTML,/快洗.*已完成/);
 assert.match(app.innerHTML,/40 °C/);
 await click({washerOlder:'10'});
 assert.deepEqual(requests.at(-1),{path:'washer-history',method:'POST',input:{device:10,before:120000}});
 assert.match(app.innerHTML,/羊毛/);
 const washerControl={target:'10',controlEntity:'button.start',control:'press',controlConfirm:washerButton.confirm};
 const before=requests.length;
 await click(washerControl,['data-control']);
 assert.equal(requests.length,before);
 confirmAnswer=true;
 await click(washerControl,['data-control']);
 assert.deepEqual(requests.at(-1).input,{device:10,entity:'button.start',control:'press'});

 // Tab switches must not disconnect the shadow root and reload its stylesheet.
 const attached=new Set(), bodyClasses=new Set();
 context.document.body.classList=bodyClasses;
 bodyClasses.remove=name=>bodyClasses.delete(name);
 app.attachShadow=()=>{};
 app.before=host=>attached.add(host);
 app.replaceChildren=()=>{app.innerHTML='';};
 let mounts=0,styleError;
 context.NestHome.mount=(host,snapshot,stale,actions)=>{
   mounts++;
   assert.ok(host.hidden);
   assert.ok(attached.has(host));
   styleError=actions.styleError;
   host.hidden=false;
   return {host,update:()=>true,dispose:()=>attached.delete(host)};
 };
 activeHome={...home,layout:{positions:[]}};
 await runInContext('refresh()',context);
 await click({tab:'总览'});
 const [scene]=attached;
 for(const name of ['设备','记录','设置']){
   await click({tab:name});
   checkNavigation(name);
   assert.equal(bodyClasses.has('has-layout'),false);
   assert.ok(attached.has(scene));
   await click({tab:'总览'});
   checkNavigation('总览');
   assert.ok(bodyClasses.has('has-layout'));
   assert.ok(attached.has(scene));
 }
 assert.equal(mounts,1);
 styleError();
 assert.equal(attached.size,0);
 assert.equal(bodyClasses.has('has-layout'),false);
 assert.match(app.innerHTML,/需要关注/);
});

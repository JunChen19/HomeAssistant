import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {createContext,runInContext} from 'node:vm';
import '../public/device-summary.js';

test('airx only reports humidifying and water shortage from explicit observations',()=>{
 const summary=(activity,action,water,status='online')=>deviceSummary({status,airx:{activity,action,
   metrics:[{label:'当前湿度',value:42,unit:'%'},{label:'水位',value:water}]}});
 assert.equal(summary('on','','正常').text,'已开启，湿度 42%');
 assert.equal(summary('on','','正常').working,false);
 assert.equal(summary('on','idle').text,'待机，湿度 42%');
 assert.equal(summary('off','humidifying').working,false);
 assert.equal(summary('on','humidifying',0).working,true);
 assert.equal(summary('on','humidifying',0).attention,false);
 assert.deepEqual(summary('on','humidifying','缺水'),{text:'缺水，已开启',working:false,attention:true,tone:'warn'});
 assert.equal(summary('on','humidifying','缺水','offline').text,'离线');
});

test('airx settings, category, controls, read-only metrics and stale states in the shared UI',async()=>{
 const entity='humidifier.demo';
 const humidity={key:'humidity',kind:'number',value:45,min:45,max:65,step:5,unit:'%'};
 const device={id:1,name:'演示加湿器',source:'airx',brand:'airx',image:'generic',status:'online',
   airx:{kind:'humidifier',activity:'on',action:'humidifying',metrics:[
     {label:'当前湿度',value:'42',unit:'%'},{label:'目标湿度',value:45,unit:'%'},
     {label:'运行模式',value:'持续加湿'},{label:'水位',value:0,unit:'%'}]},
   controls:[{entity,available:true,operations:[
     {key:'power',kind:'power',value:true,canTurnOn:true,canTurnOff:true},humidity,
     {key:'mode',kind:'choice',choices:['auto','continuous'],value:'continuous',choiceLabels:{continuous:'持续加湿'}},
   ]}]};
 const home={devices:[device,{id:2,source:'xiaomi_home',image:'plug',name:'演示插座'}],rules:[],events:[],
   bridge:{},sources:[{id:'airx',state:'connected'}],haUi:'https://demo.example'};
 const elements={'#app':{querySelector:()=>null,querySelectorAll:()=>[],classList:{toggle(){}}},nav:{},'.toast':{},'.voice-controls':{}};
 const html=()=>elements['#app'].innerHTML;
 const listeners={};
 let opened,command;
 const window={scrollTo(){},open:url=>{opened=url;}};
 const fetch=async(path,{body})=>{
   if(path==='api/control'){command=JSON.parse(body);humidity.value=command.value;}
   return {status:200,json:async()=>structuredClone(path==='api/control'?{confirmed:true,home}:home)};
 };
 const context=createContext({window,URL,fetch,sessionStorage:{getItem:()=>'演示账号'},
   document:{querySelector:key=>elements[key],addEventListener:(key,fn)=>{listeners[key]=fn;}},
   setTimeout(){},clearTimeout(){},setInterval(){}});
 const click=(dataset,attrs=[])=>listeners.click({target:{closest:()=>({dataset,hasAttribute:key=>attrs.includes(key)})}});
 const source=file=>readFileSync(new URL('../public/'+file,import.meta.url),'utf8');
 for(const [,file] of source('index.html').matchAll(/<script src="([^"]+)"/g))runInContext(source(file),context);
 await new Promise(resolve=>setImmediate(resolve));
 await click({tab:'设置'});
 assert.match(html(),/airx<\/h3>.*已连接 · 1 台.*Tuya Local 和 LocalTuya/);
 await click({authorize:'airx'});
 assert.equal(opened,'https://demo.example/config/integrations/dashboard/add?domain=tuya');
 await click({tab:'设备'});
 await click({filter:'airx'});
 assert.match(html(),/data-filter="airx" aria-pressed="true".*humidifier\.svg.*正在加湿/);
 assert.doesNotMatch(html(),/演示插座/);
 await click({device:'1'});
 assert.match(html(),/关闭加湿器.*目标湿度降低5%" disabled.*目标湿度升高5%".*aria-pressed="true">持续加湿.*水位.*0 %/);
 assert.doesNotMatch(html(),/除湿|猫砂盆/);
 await click({target:'1',controlEntity:entity,control:'humidity',xiaomiValue:'50'},['data-control','data-xiaomi-value']);
 assert.deepEqual(command,{device:1,entity,control:'humidity',value:50});
 assert.match(html(),/50<span>%/);
 assert.match(elements['.toast'].textContent,/设备状态已更新/);
 home.bridge.error='同步失败';
 await runInContext('refresh()',context);
 assert.match(html(),/状态未知/);
 assert.doesNotMatch(html(),/正在加湿|42<span>|50<span>|aria-pressed="true"/);
 for(const [button] of html().matchAll(/<button [^>]+data-control=[^>]+>/g))assert.match(button,/ disabled/);
 delete home.bridge.error;
 device.controls=[];
 device.airx.metrics.at(-1).value='缺水';
 await runInContext('refresh()',context);
 assert.match(html(),/role="status"><strong>缺水.*45<span>%.*运行模式.*持续加湿.*暂未提供此设备的可用控制项/);
 assert.doesNotMatch(html(),/data-control=/);
 device.status='offline';
 await runInContext('refresh()',context);
 assert.match(html(),/离线/);
 assert.doesNotMatch(html(),/缺水|持续加湿|42<span>/);
});

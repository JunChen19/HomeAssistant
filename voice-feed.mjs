import {createHash} from 'node:crypto';
import {voiceAliasMatches,withoutVoiceAlias} from './voice.mjs';

const compact=text=>text.normalize('NFKC').toLowerCase().replace(/[\s，,。！!、]/gu,'');
const feedWords=/加餐|补餐|喂食(?!器)|出粮|开饭|弄点吃的|喂(?:一下|点)?(?:猫咪|猫猫|小猫|猫)|喂[一二两三四五六七八九十\d]+份/u;
const petWords=/猫咪|小猫|猫猫|(?:给|喂|帮)猫|猫粮|小佩|喂食器|主子/u;
const similar=/夹菜|加菜|家餐|佳餐|加歺/u;
const query=/查询|查看|看看|查下|记录|历史|状态|余粮|剩余|多少|几[份点时次]|了吗|是否|有没有|什么时候|过了没|成功没/u;
const deferred=/别|不要|不[用许准可以]|不(?:给|加餐|喂|出粮)|没(?:给|加餐|喂|出粮)|不想|想了解|教我|怎么|如何|能否|会不会|刚刚|已经|昨天|暂不|先不|取消|停止|撤销|稍后|以后|晚点|等会|等到|之后|再说|[明后]天|今[晚早]|[早中午晚]上|到点|[时点]钟|[0-9一二两三四五六七八九十]+点|分钟后|小时后|预约|定时|计划|假[如设]|如果|要是|能不能|可不可以/u;
const number='[0-9]+(?:[.][0-9]+)?|十[一二三四五六七八九]?|[零〇一二两三四五六七八九]十?|半';
const quantity=new RegExp(`(${number})(?:份|克|g|勺|杯|顿|餐|次|包)`,'gu');
const numberValue=value=>Number.isFinite(Number(value))?Number(value):
  ({零:0,〇:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10})[value];
const scopeWords=/(?:第)?(?:[0-9一二两三四五六七八九十左右ab]+)(?:号|[侧边]|个)?(?:粮仓|仓)|双(?:粮仓|仓)/gu;
const directFeed=/^(?:请|麻烦|帮我|帮忙|现在|立刻|马上|再|让|用|把|给|我家|我的|小佩|喂食器|猫咪|猫猫|小猫|猫|主子|出|来|各|分别|都|和|以及|一起|一下|一点|点|多点|少点|吧|一下子|就|只|加|语音)*$/u;
function straightforward(text,pending,petContext){
  const words=text.replace(scopeWords,'').replace(quantity,'').replace(new RegExp(feedWords.source,'gu'),'')
    .replace(/(?:第)?[1-9一二三四五六七八九](?:个|台|项)$/u,'');
  return directFeed.test(words)&&(pending||!(/弄点吃的|开饭/u.test(text))||petContext);
}
const hopperNumber=value=>/[1一左a]/u.test(value)?1:2;

function spec(text){
  const servings=[];
  let explicit=false;
  const single=new RegExp(`(?:第)?([12一二左右ab])(?:号|[侧边])?(?:粮仓|仓)(?:各|分别|出粮|出|给|加|喂)?(?:来)?(${number})份`,'gu');
  const each=new RegExp(`(?:双|两|二|2|两个|两个粮)(?:粮仓|仓)(?:各|分别各|分别)(?:出粮|出|给|加|喂)?(${number})份`,'gu');
  let residual=text.replace(each,(_,amount)=>{
    explicit=true;
    servings.push({hopper:1,amount:numberValue(amount)},{hopper:2,amount:numberValue(amount)});
    return '';
  }).replace(single,(_,hopper,amount)=>{
    explicit=true;
    servings.push({hopper:hopperNumber(hopper),amount:numberValue(amount)});
    return '';
  });
  const totals=[...residual.matchAll(quantity)];
  if(!explicit&&totals.length===1&&totals[0][0].endsWith('份')&&[1,2].includes(numberValue(totals[0][1])))
    residual=residual.replace(totals[0][0],'');
  const modifiers=/[0-9零〇一二两三四五六七八九十半几每]+(?:号|份|克|g|勺|杯|顿|餐|次|包)|(?:粮仓|[左右双两一二]仓|仓位|单仓|号仓)|多[一]?点|少[一]?点|一点|适量|[0-9]/u;
  if(modifiers.test(residual.replace(/加餐|补餐|两仓都|双仓都/gu,'')))return null;
  if(explicit&&(!servings.every(({amount})=>Number.isInteger(amount)&&amount>=1&&amount<=10)||
     new Set(servings.map(({hopper})=>hopper)).size!==servings.length))return null;
  return explicit?servings:[{hopper:1,amount:1},{hopper:2,amount:1}];
}

export async function handleFeed({uid,text,alternatives=[],requestId,devices,previous,refreshDevices,feedAction,signal}){
  let phrase=compact(text);
  const pending=previous?.kind==='petkit-feed'?previous:null;
  const feeders=devices.filter(device=>device.source==='petkit'&&device.petkit?.kind==='feeder');
  const named=value=>{
    const matches=voiceAliasMatches(value,devices);
    const alias=matches.find(({device,alias})=>feeders.includes(device)||device.customAliases?.includes(alias))?.alias;
    return {matches:matches.filter(row=>row.alias===alias),command:alias?withoutVoiceAlias(value,alias):value};
  };
  let spoken=named(phrase);
  const petContext=petWords.test(phrase)||spoken.matches.some(({device})=>feeders.includes(device));
  let correctedText;
  if(similar.test(spoken.command)&&petContext&&!spoken.matches.some(({alias})=>similar.test(alias))){
    correctedText=text.replace(similar,'加餐');
    const proposed=alternatives.find(value=>compact(value)===compact(correctedText));
    correctedText=proposed??correctedText;
    phrase=compact(correctedText);
    spoken=named(phrase);
  }
  const {command}=spoken;
  if(query.test(phrase))return null;
  if(deferred.test(phrase)||/[?？吗么呢]/u.test(phrase)){
    return feedWords.test(command)?{reply:'请直接说出现在要执行的加餐指令。'}:null;
  }
  const ordinal=/^第?([1-9一二三四五六七八九])(?:个|台|项)$/u.exec(phrase);
  const matches=[...new Set(spoken.matches.map(({device})=>device))];
  const hopperCommand=/^(?:(?:请|帮我|给|用)?第?[0-9一二两三四五六七八九十左右ab]+(?:号|[侧边]|个)?(?:粮仓|仓)|双(?:粮仓|仓))/u.test(command);
  const followupSpec=hopperCommand||/^[零〇一二两三四五六七八九十半0-9]+份$/u.test(command);
  const isFeed=feedWords.test(command);
  if(!isFeed&&!hopperCommand&&!(pending&&(matches.length||ordinal||followupSpec)))return null;
  if(matches.some(device=>!feeders.includes(device))){
    return isFeed||hopperCommand?{reply:'请说出要加餐的喂食器和份量。',correctedText}:null;
  }
  if(!feeders.length)return {reply:'语音助手没有获准使用的小佩喂食器。',correctedText};
  const pool=pending&&!isFeed?feeders.filter(device=>pending.ids.includes(device.id)):feeders;
  const candidates=ordinal&&pending?[feeders.find(device=>device.id===pending.ids[numberValue(ordinal[1])-1])].filter(Boolean):
    matches.length?matches:pool;
  const followupChoice=!!pending&&(ordinal||matches.length&&!command);
  if(!straightforward(command,pending,petContext))return {reply:'请一次说一条明确的即时加餐指令。',correctedText};
  const explicitHoppers=value=>[...value.matchAll(scopeWords)].map(match=>match[0]
    .replace(/第|号|侧|边|粮|仓/gu,'').replace(/[一左a]/gu,'1').replace(/[右b]/gu,'2'));
  const otherPhrases=alternatives.map(compact).filter(value=>value!==phrase).map(value=>({value,...named(value)}));
  const candidateConflict=otherPhrases.some(({value,command:residual})=>
    (feedWords.test(residual)||similar.test(residual)||petWords.test(value)||explicitHoppers(residual).length)&&
      (deferred.test(value)||query.test(value)||
       JSON.stringify(explicitHoppers(residual))!==JSON.stringify(explicitHoppers(command))||
       JSON.stringify([...residual.matchAll(quantity)].map(match=>numberValue(match[1])))!==
       JSON.stringify([...command.matchAll(quantity)].map(match=>numberValue(match[1])))));
  const otherDevice=otherPhrases.some(({matches})=>matches.some(({device})=>!candidates.includes(device)));
  if(otherDevice)return {reply:'识别到不同的喂食器，请说出设备和份量。',correctedText};
  const servings=candidateConflict?null:followupChoice?pending.servings:spec(command);
  if(candidates.length!==1){
    const labels=candidates.map(device=>`${device.area??''}${device.name}`);
    return {reply:labels.length?`你要用哪台喂食器？${labels.join('、')}。`:'请说出要加餐的喂食器名称。',
      correctedText,choices:labels.map((_,i)=>'第'+(i+1)+'台'),followUp:true,state:{kind:'petkit-feed',ids:(candidates.length?candidates:pool).map(device=>device.id),servings}};
  }
  if(!servings)return {reply:'请说每个粮仓的份量，例如“两仓各一份”或“一号仓两份”。',correctedText,
    followUp:true,state:{kind:'petkit-feed',ids:[candidates[0].id],servings:null}};
  const device=refreshDevices().find(item=>item.id===candidates[0].id&&item.sourceKey===candidates[0].sourceKey&&item.name===candidates[0].name);
  if(!device||signal?.aborted)return {reply:'喂食器授权或语音会话已变化，请重新发出指令。',correctedText};
  if(device.status!=='online')return {reply:`${device.name}离线或状态未知。`,correctedText};
  if(servings.some(({hopper})=>!device.petkit?.hoppers?.[hopper-1]?.feed?.available))
    return {reply:`${device.name}的所选粮仓不支持当前出粮操作。`,correctedText};
  const hash=createHash('sha256').update(JSON.stringify([uid,requestId])).digest('hex').slice(0,32);
  const nonce=hash.replace(/^(........)(....)(....)(....)(............)$/u,'$1-$2-$3-$4-$5');
  try{
    const {results,error}=await feedAction(device.id,{action:'feed',servings,nonce});
    const recorded=results.filter(item=>item.recorded).map(({hopper,amount})=>`${hopper} 号仓 ${amount} 份`);
    const unknown=results.find(item=>!item.recorded);
    const reply=[recorded.length?`${device.name}已记录${recorded.join('、')}。`:'',
      unknown?`${unknown.hopper} 号仓尚未读到出粮记录。`:'',error,
      unknown&&results.length<servings.length?'后续粮仓未执行。':'',
      unknown||error?'请先查看喂食器记录。':''].filter(Boolean).join('');
    return {reply,correctedText};
  }catch(e){
    return {reply:[400,404,409,502].includes(e.status)?e.message:'加餐结果暂未确认，请先查看喂食器记录。',correctedText};
  }
}

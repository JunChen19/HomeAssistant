import {amount,voiceAliasMatches} from './voice.mjs';
import {miHelp} from './voice-mi.mjs';
import {petHelp} from './voice-pets.mjs';
import {petkitCameraProblem} from './petkit.mjs';
import {rockHelp} from './voice-rock.mjs';

const clean=s=>s.normalize('NFKC').replace(/[\s，,。！？!?、]/gu,'').replace(/^(?:请问|请|麻烦|帮我|请帮我)+/u,'');
const label=d=>[d.area,d.name].filter(Boolean).join(' · ');
const identity=d=>JSON.stringify([d.id,d.sourceKey,d.name,d.area]);
const feeder=d=>d.petkit?.kind==='feeder';
const hasCamera=d=>feeder(d)&&!!d.petkit.camera;
const albumPageKinds=new Set(['album','pet_eat','pet_visit','pet_feed','pet_highlights','pet_highlight_list','pet_highlight_sync']);
const dayLabels={today:'今天',yesterday:'昨天'};
const canceledPageRequest=/不要|不用|别|取消|不想|不看|不打开|不跳|不制作|不生成|如果|假如|稍后|等会|明天|之后/;
const highlightCreation=/(?:制作|生成|合成)(?!好|完成)|做(?:一[个份段]|[个份]|一下)|做(?=(?:今天的?|昨天的?|小佩)?每日精彩)/;
const highlightHelp='请在小佩 App 制作「每日精彩」。制作完成后可在小佩 App 播放和下载。';
const confirmPageRequest=/^(?:确认跳转|跳转|打开|确认|确定|好的?|是的|可以|嗯)$/;
const emailHelp='说“设置告警邮箱”“修改收件邮箱”“试发一封告警邮件”或“关闭邮件提醒”，确认跳转后在页面操作。请勿说出邮箱地址。';
const testEmail=/^(?:我想|我要)?(?:试发(?:送)?(?:一?封)?|测试(?:一下)?(?:发送)?(?:一?封)?|发(?:送)?(?:一?封)?测试)(?:设备)?(?:告警|报警|异常)?(?:邮件|邮箱)(?:提醒|通知)?$/;
const emailSetting=/^(?:我想|我要|如何|怎么)?(?:打开|进入|跳转到|查看|查询|看看|设置|修改|更改|更换|绑定|添加|删除|移除|清空|关闭|关掉|停用|开启|启用)?(?:一下)?(?:我的|当前|家庭|账号|用户)?(?:设备)?(?:异常|故障)?(?:告警|报警|通知|提醒)?的?(?:收件|电子)?(?:邮箱|邮件)(?:地址|通知|提醒|告警)?(?:设置|是什么|是多少|页面|吗)?$/;
// Keep these intents distinct from both the vacuum's map and spoken status queries.
const showLayout=/^(?:我想|我要)?(?:(?:打开|进入|跳转到|查看|看看|看一下|看)?(?:(?:全屋|全家|家庭|家里|我家)的?(?:设备)?(?:布局图?|户型图|地图|总览)|户型图)|(?:查看|看看|看一下)全屋的?设备)(?:页面)?$/;
const editLayout=/^(?:我想|我要)?(?:打开|进入)?(?:编辑|调整|修改)(?:(?:全屋|家庭|家里)的?)?(?:设备)?(?:布局|摆放位置|摆放)(?:页面)?$/;
const showCats=/^(?:我想|我要)?(?:查看|看看|看一下|看|打开)(?:总览里?的?)?(?:两只)?(?:缅因猫(?:动画)?|猫咪动画|小猫动画|动画猫)$/;
const highlightClock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const pages=[
  ['pet_live','实时视频',/实时视频|实时影像|直播|^看看猫咪$/,hasCamera],
  ['camera','实时画面',/实时画面|相机画面|摄像头画面|相机单帧|^看看猫$|查看相机|单帧画面/,hasCamera],
  ['pet_eat','进食影像',/(?:宠物)?进食(?:影像|视频|照片|录像|回放)/,feeder],
  ['pet_visit','宠物到访影像',/(?:宠物)?到访(?:影像|视频|照片|录像|回放)|宠物(?:影像|视频|照片|录像|回放)/,feeder],
  ['pet_feed','出粮影像',/出粮(?:影像|视频|照片|录像|回放|归档)/,feeder],
  ['pet_highlight_status','每日精彩同步状态',/(?:上次|最近一次|最后一次)?(?:每日精彩|小佩成片)(?:的)?(?:自动获取|自动同步|同步|归档)(?:状态|结果|成功了(?:吗)?|得怎么样)|(?:自动获取|自动同步)(?:小佩)?每日精彩的?(?:状态|结果)/,feeder],
  ['pet_highlight_list','小佩成片查询',/(?:查询|查看|看看)(?:今天的?|昨天的?|的)?(?:小佩)?成片|(?:小佩)?成片(?:查询|列表)/,feeder],
  ['pet_highlight_sync','小佩每日精彩同步',/(?:同步|导入)(?:今天的?|昨天的?|的)?(?:小佩)?每日精彩|(?:小佩)?每日精彩(?:同步|导入)/,feeder],
  ['pet_highlights','小佩每日精彩',/(?:小佩)?每日精彩|每日回顾/,feeder],
  ['album','影像相册',/相册|事件视频|出粮归档|视频回放|录像|视频片段/,feeder],
  ['map','清扫地图',/地图/,d=>d.roborock?.kind==='vacuum'&&!!d.roborock.map],
  ['history','洗护记录',/洗护记录|洗衣记录|洗护历史|洗衣历史/,d=>d.roborock?.kind==='washer'],
  ['plan','喂食计划编辑页',/(?:编辑|修改|新增|添加|删除|调整|打开|查看编辑|设置|更改|新建).*(?:喂食计划|餐次|定时喂食|喂食时间)/,d=>feeder(d)&&!!d.petkit.plan],
  ['plug_usage','用电详情',/用电详情|用电页面/,d=>d.xiaomi?.kind==='plug'],
  ['detail','设备详情',/设备详情|设备页面|详情页/,()=>true],
];
function pageReady(kind,d){
  if(kind==='camera'||kind==='pet_live')return petkitCameraProblem(d.status,d.petkit,kind==='pet_live');
  if(kind==='map'&&d.status!=='online')return '扫地机离线或状态未知，暂时无法读取地图。';
}
function pick(devices,field,extra={}){
  const options=devices.map((d,i)=>({key:identity(d),text:(i+1)+' · '+label(d)}));
  return {reply:'请选择设备。',choices:options.map(o=>o.text),followUp:true,state:{[field]:{options,...extra}}};
}
function picked(text,devices,pending){
  const index=/^第?([一二两三四五六七八九十0-9]+)(?:台|个|号)?$/.exec(clean(text));
  const option=(index&&pending.options[amount(index[1])-1])||pending.options.find(o=>o.text===text||clean(o.text)===clean(text));
  if(option)return devices.filter(d=>identity(d)===option.key);
  const eligible=devices.filter(d=>pending.options.some(o=>o.key===identity(d)));
  return eligible.filter(d=>d.aliases?.includes(clean(text).toLowerCase()));
}
const unique=matches=>[...new Set(matches.map(m=>m.device))];
export function voiceSummary(d){
  if(feeder(d)&&d.petkit.hoppers?.some(h=>h.feed?.available))
    return '加餐免确认，请核对粮仓和份量。说“'+d.name+'操作手册”查看详情';
  const samples=examplesFor(d).slice(0,2);
  return samples.length?'试着说“'+samples.join('”或“')+'”':'查询在线状态，更多用法见操作手册';
}
function examplesFor(d){
  return d.xiaomi?miHelp(d):d.roborock?rockHelp(d):d.petkit||d.neakasa?petHelp(d):[];
}
const intro='我是栖家语音助手，可以查询和操作你授权的家庭设备。';
function deviceGuide(d){
  const examples=examplesFor(d);
  const views=pages.filter(([kind,,,supports])=>!['pet_highlight_sync','pet_highlight_status'].includes(kind)&&supports(d)).map(([,title])=>'打开'+d.name+title);
  const media=feeder(d)?[
    ...(hasCamera(d)?['看'+d.name+'实时视频','重试'+d.name+'直播']:[]),
    '看'+d.name+'进食视频','查看'+d.name+'的小佩每日精彩','查询'+d.name+'的每日精彩同步状态',
    '看'+d.name+'宠物视频','查询'+d.name+'的小佩成片',
  ]:[];
  const lines=[...new Set([...examples.slice(0,2),...media,...examples.slice(2),d.name+'状态怎么样',d.name+'在线吗',...views])];
  const temperature=d.controls?.flatMap(group=>group.operations).find(op=>op.key==='temperature'&&op.kind==='number');
  const notes=[temperature&&'目标温度可设为 '+temperature.min+'–'+temperature.max+(temperature.unit||'℃')+'，每次可调 '+temperature.step+' 度。',
    feeder(d)&&d.petkit.hoppers?.some(h=>h.feed?.available)&&'加餐发送后直接出粮，请先核对粮仓和份量。',
    feeder(d)&&'查看影像需先确认跳转。支持自动获取时，可查询最近一次每日精彩同步状态。'+highlightHelp,
    d.xiaomi?.plug?.switch&&'插座通电和断电都需要确认。'].filter(Boolean);
  return {examples:lines,notes,reply:label(d)+' · 操作手册'+(d.status==='online'?'':'（当前离线或状态未知）')+
    '\n'+notes.map(n=>n+'\n').join('')+'可以这样说\n'+lines.map(x=>'· '+x).join('\n')+
    '\n\n需要确认时，请核对设备和操作，再说“确认”或“取消”。',
    speech:label(d)+'，可以试试说，'+lines.slice(0,3).join('，或者说，')+'。更多说法请看操作手册。'};
}
function replyHighlightStatus(d,info){
  if(info?.enabled!==true)return {reply:label(d)+'暂未提供每日精彩的自动获取状态。可在影像相册检查可用的成片入口。'};
  const checked=Number.isFinite(info.lastChecked)?'上次检查为北京时间 '+highlightClock.format(info.lastChecked)+'。':'';
  const saved=info.saved>0?`本轮已归档 ${info.saved} 条。`:'本轮暂无新归档。';
  const result={waiting:'等待自动检查。',ok:saved,partial:saved+'部分成片未能同步，可在相册查询后手动同步。',
    error:'最近检查失败，可在相册查询成片后手动同步。'}[info.state]||'暂未读到检查结果。';
  return {reply:label(d)+'的每日精彩。'+checked+result};
}
export function guideVoice({text,devices,previous}){
  const s=clean(text);
  if(previous?.guidePick){
    const selected=picked(text,devices,previous.guidePick);
    if(selected.length===1)return deviceGuide(selected[0]);
  }
  const general=/^(?:你是谁(?:啊|呀|呢)?|你叫什么(?:名字)?|介绍一下你自己|你是干什么的|你能做些什么|我能做什么|你可以做什么事|你(?:都)?(?:能|可以|会)(?:帮我)?(?:做|干|操作|控制)?(?:点|些)?(?:什么|啥|哪些设备)(?:呢|啊)?|(?:我)?(?:可以|能)让你(?:做|干)什么|我可以让你做什么|你有(?:哪些|什么)功能|(?:语音助手)?(?:操作手册|使用说明|使用帮助|帮助|怎么用)|有哪些指令|怎么使用你|你能帮我干嘛|你能做什么事情|你会什么|你能干嘛|你都有什么功能|你可以帮我什么)$/u.test(s);
  const specific=/(?:怎么|如何)(?:使用|操作|控制|用|调节|开关)|(?:能|可以|支持|有)(?:做|干|执行|用|进行)?(?:什么|哪些)(?:功能|操作|指令)|(?:可以|能)(?:做|干)什么(?:呢|啊)?$|(?:操作手册|使用说明|使用帮助|怎么用|有哪些指令)$/u.test(s);
  if(!general&&!specific)return null;
  if(!devices.length)return {reply:intro+'请在“设置 → 语音助手 → 设置”选择设备并保存，再问“我可以如何操作取暖器”。\n'+emailHelp};
  if(!general){
    const found=unique(voiceAliasMatches(s,devices));
    if(found.length===1)return deviceGuide(found[0]);
    if(found.length>1)return pick(found,'guidePick');
  }
  const reply=(general?intro:'没有匹配到已授权设备。')+'\n\n问状态，可以说“查看全屋设备状态”“家里哪些设备正在工作”“哪些设备需要处理”“家里有哪些离线设备”或“低电量告警”。\n看户型，可以说“打开全屋布局”“查看全屋设备”或“编辑布局”。单指左右拖动旋转房屋，双指捏合缩放、拖动平移。编辑时拖动设备并保存。说“看看缅因猫”，确认后可在总览查看动画。\n查作业记录，可以问“最近有哪些设备完成了工作？”\n'+emailHelp+'\n查用法，可以问“我可以如何操作'+devices[0].name+'？”\n需要看画面、地图或记录时，我会先问你是否跳转。\n\n选择设备或说出序号查看用法。查看手册不会执行操作。';
  return {...pick(devices,'guidePick'),reply,speech:reply};
}

// Leave map selection and spoken history queries to the device handler.
function kindOfSetting(s,kind){
  if(kind==='map')return /(?:切换|选择|设置|设为|设成|调到|调成|改为|改成|当前地图|使用地图|换成)/.test(s);
  if(kind==='history'&&/上次|最近一次/.test(s))return true;
  return false;
}
export function pageVoice({text,devices,previous,canOpenPetkitApp=false,autoHighlightsFor}){
  const s=clean(text);
  if(previous?.alertEmail&&confirmPageRequest.test(s))
    return previous.alertEmail==='test'?
      {reply:'请核对收件邮箱，再点「发送测试邮件」并确认。',navigate:{kind:'alert_email',test:true}}:
      {reply:'请在「设置 → 设备告警邮件」核对收件邮箱。',navigate:{kind:'alert_email'}};
  if(previous?.alertEmail&&/^(?:别|不|不要|不用|取消)(?:跳转|打开|进入)?$/.test(s))return {reply:'已取消页面请求。'};
  if(testEmail.test(s))
    return {reply:'是否跳转到「设备告警邮件」？请在页面点「发送测试邮件」并确认后试发。',
      choices:['确认跳转','取消'],followUp:true,state:{alertEmail:'test'}};
  if(emailSetting.test(s))
    return {reply:'是否跳转到「设备告警邮件」？请在页面保存收件邮箱。要关闭提醒，请点「移除邮箱」并确认。',
      choices:['确认跳转','取消'],followUp:true,state:{alertEmail:'edit'}};
  // Keep addresses and unsupported mail requests out of device control and cloud fallback.
  if(/@|艾特|邮箱地址已隐藏/.test(s)||/邮箱|邮件/.test(s)&&!voiceAliasMatches(s,devices).some(({alias})=>/邮箱|邮件/.test(alias)))
    return {reply:canceledPageRequest.test(s)?'已取消页面请求。':'语音助手无法代填或播报邮箱。'+emailHelp};
  if(typeof previous?.layoutEdit==='boolean'&&confirmPageRequest.test(s)){
    if(!devices.length)return {reply:'设备授权已变化，请重新说明。'};
    return previous.layoutEdit?
      {reply:'请在总览的「编辑布局」中调整设备位置并保存。',navigate:{kind:'home_layout_edit'}}:
      {reply:'请在总览查看全屋布局。单指左右拖动旋转房屋，双指缩放或平移。',navigate:{kind:'home_layout'}};
  }
  if(showCats.test(s)){
    if(!devices.length)return {reply:'请先在栖家设置中选择语音设备。'};
    return {reply:'两只缅因猫是动画，无法反映真实宠物的位置。是否跳转到总览查看？',
      choices:['确认跳转','取消'],followUp:true,state:{layoutEdit:false}};
  }
  const layoutEdit=editLayout.test(s);
  if(layoutEdit||showLayout.test(s)){
    if(!devices.length)return {reply:'请先在栖家设置中选择语音设备。'};
    const reply=layoutEdit?'是否进入「编辑布局」？位置需要在页面调整并保存。':'是否跳转到总览查看全屋布局？';
    return {reply,choices:['确认跳转','取消'],followUp:true,state:{layoutEdit}};
  }
  if(previous?.petkitApp&&confirmPageRequest.test(s)){
    return canOpenPetkitApp&&devices.some(feeder)?
      {reply:'请在小佩 App 中自行点击制作「每日精彩」。',navigate:{kind:'petkit_app'}}:{reply:highlightHelp};
  }
  if(previous?.view&&confirmPageRequest.test(s)){
    const {key,kind,day}=previous.view;
    const page=pages.find(([k])=>k===kind);
    const d=devices.find(d=>identity(d)===key);
    if(!d||!page?.[3](d))return {reply:'设备授权或页面已变化，请重新说明。'};
    const error=pageReady(kind,d);
    return error?{reply:error}:{reply:'请查看'+label(d)+'的'+(dayLabels[day]||'')+page[1]+'。若未自动跳转，请从设备详情打开。',navigate:{kind,device:d.id,...(day&&{day})}};
  }
  if(s==='确认跳转')return {reply:'没有待确认的页面，请重新说明。'};
  const aliases=voiceAliasMatches(s,devices);
  const intent=aliases.length?s.toLowerCase().replace(aliases[0].alias,''):s;
  if(/每日精彩|每日回顾|本地回顾/.test(intent)&&highlightCreation.test(intent)){
    if(canceledPageRequest.test(s))return {reply:'已取消页面请求。'};
    if(canOpenPetkitApp&&devices.some(feeder))return {reply:highlightHelp+'是否打开小佩 App？',choices:['确认跳转','取消'],
      followUp:true,state:{petkitApp:true}};
    return {reply:highlightHelp};
  }
  if(/本地回顾/.test(intent)){
    if(canceledPageRequest.test(s))return {reply:'已取消页面请求。'};
    return {reply:'影像相册可以查看小佩原版成片。可说「查看小佩每日精彩」。'};
  }
  let page=pages.find(([, ,pattern])=>pattern.test(intent));
  let day;
  let found;
  if(previous?.viewPick){
    const selected=picked(text,devices,previous.viewPick);
    if(selected.length){page=pages.find(([k])=>k===previous.viewPick.kind);found=selected;day=previous.viewPick.day;}
  }
  if(!page)return null;
  if(kindOfSetting(intent,page[0]))return null;
  if(canceledPageRequest.test(s))
    return {reply:'已取消页面请求。'};
  const [kind,title,,supports]=page;
  if(albumPageKinds.has(kind)&&!found){
    if(/昨天|昨日/.test(intent))day='yesterday';
    else if(/今天|今日/.test(intent))day='today';
  }
  // Do not substitute the only authorized camera for a different named room/device.
  if(!found&&kind!=='plan'){
    const extra=intent.replace(page[2],'').replace(/(?:打开|跳转到|跳转|进入|带我去|给我|查询|查看|看看|看下|看一下|看|播放|(?:我|已)?(?:制作|生成)(?:好|完成)的?|一下|我想|我要|能不能|可以|请|帮我|的|页面|一张|今天|今日|昨天|昨日|最近|吧|吗|清扫|扫地|机器人|小佩|石头|喂食器|相机|摄像头|影像|设备|实时|视频|回放)/gu,'');
    // Keep retry and this feeder synonym local to viewing live video.
    const liveRequest=kind==='pet_live'&&/^(?:重试|重连|重新连接)?$/u.test(extra.replace('喂食机',''));
    if(extra&&!liveRequest)return {reply:'请说出已授权的完整设备名和要查看的页面。'};
  }
  const named=unique(aliases);
  found=(found??(named.length?named:devices)).filter(supports);
  if(!found.length)return {reply:'已授权的对应设备没有提供'+title+'。请检查设备页面和语音授权。'};
  if(found.length>1)return pick(found,'viewPick',{kind,...(day&&{day})});
  const d=found[0],error=pageReady(kind,d);
  if(error)return {reply:error};
  if(kind==='pet_highlight_status')return replyHighlightStatus(d,autoHighlightsFor?.(d.id));
  const note={camera:'打开后获取一帧画面，可手动刷新。',
    pet_live:d.petkit?.camera?.available?'跳转后尝试连接直播。':'Home Assistant 显示相机暂不可用，跳转后将重试直播。',
    pet_highlights:'相册会显示已导入的小佩原版。',
    pet_highlight_list:'如 Home Assistant 提供查询入口，请在相册点击「查询小佩成片」。',
    pet_highlight_sync:'如果相册提供同步，请先点击「查询小佩成片」，再对可用记录点击「同步原版」。',
    plan:'请在页面核对并保存，当前没有修改计划。'}[kind]||'';
  return {reply:note+'是否跳转到'+label(d)+'的'+(dayLabels[day]||'')+title+'？',choices:['确认跳转','取消'],followUp:true,state:{view:{kind,key:identity(d),...(day&&{day})}}};
}

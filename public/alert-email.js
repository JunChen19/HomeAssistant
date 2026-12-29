'use strict';

let alertEmailWrite=null;

function focusAlertEmail(){
  const card=app.querySelector('[data-alert-email]');
  if(!card)return;
  const edit=card.querySelector('[data-email-edit]');
  if(edit)return edit.click();
  const field=card.querySelector('input,button');
  if(field)field.focus({preventScroll:true});
  else card.dataset.focusEmail='true';
  card.scrollIntoView({block:'center'});
}

async function loadAlertEmail(card){
  card.innerHTML='<h3>设备告警邮件</h3><div class="sub" role="status">正在读取邮箱设置…</div>';
  // Coming back to settings while a save is in flight must show the saved address.
  if(alertEmailWrite)await alertEmailWrite.catch(()=>{});
  if(!card.isConnected)return;
  try{
    const settings=await api('alert-email');
    if(!card.isConnected)return;
    renderAlertEmail(card,settings);
  }catch{
    if(!card.isConnected)return;
    card.innerHTML='<h3>设备告警邮件</h3><p class="info" role="status">暂时无法读取邮箱设置。</p><button type="button">重试</button>';
    card.querySelector('button').onclick=()=>loadAlertEmail(card);
  }
  if(card.dataset.focusEmail){delete card.dataset.focusEmail;focusAlertEmail();}
}

function renderAlertEmail(card,settings,editing=false,message=''){
  const {email,configured,lastStatus,lastAt}=settings;
  const state=!configured?badge('待配置','quiet'):!email?badge('未开启','quiet'):
    lastStatus==='failed'?badge('发送失败','bad'):badge('已开启');
  const delivery={pending:'等待发送',sent:'邮件服务已接收',failed:'上次发送失败'}[lastStatus];
  const preview=email&&!editing;
  card.innerHTML='<div class="row between"><h3>设备告警邮件</h3>'+state+'</div>'+
    '<div class="sub">通过邮件接收喂食机缺粮、饮水机缺水等告警。</div>'+
    (!configured?'<div class="email-warning sub">家庭服务器尚未配置 SMTP。可先保存邮箱，配置后才会发送。</div>':'')+
    (preview?'<div class="row between email-address"><strong>'+esc(email[0]+'***'+email.slice(email.indexOf('@')))+'</strong>'+
      '<button type="button" data-email-edit>修改邮箱</button></div>'+
      (configured&&delivery?'<div class="sub">'+esc(delivery)+(lastAt?' · '+esc(when(lastAt)):'')+'</div>':''):
      '<form><fieldset><label for="alert-email">收件邮箱</label>'+
      '<input id="alert-email" type="email" placeholder="name@example.com" required maxlength="254" pattern=".+@.+[.].+" title="请输入完整的收件邮箱，如 name@example.com" autocomplete="off" autocapitalize="none" spellcheck="false">'+
      '<div class="actions"><button type="submit" class="primary">保存邮箱</button>'+
      (email?'<button type="button" data-email-cancel>取消</button><button type="button" class="link" data-email-remove>移除邮箱</button>':'')+
      '</div></fieldset></form>')+
    '<div class="sub" role="status">'+esc(message)+'</div>';
  if(preview){
    card.querySelector('[data-email-edit]').onclick=()=>renderAlertEmail(card,settings,true);
    return;
  }
  const form=card.querySelector('form'),input=form.querySelector('input'),fields=form.querySelector('fieldset');
  if(email){
    input.value=email;
    form.querySelector('[data-email-cancel]').onclick=()=>renderAlertEmail(card,settings);
    form.querySelector('[data-email-remove]').onclick=()=>{
      if(confirm('移除收件邮箱？此账号将停止接收设备告警邮件。'))return save('');
    };
  }
  form.onsubmit=event=>{
    event.preventDefault();
    event.stopPropagation();
    return save(input.value.trim());
  };
  if(editing)focusAlertEmail();

  async function save(address){
    if(fields.disabled)return;
    fields.disabled=true;
    const status=card.querySelector('[role="status"]');
    status.classList.remove('error');
    status.textContent='正在保存…';
    const request=alertEmailWrite=api('alert-email',{email:address});
    try{
      const next=await request;
      if(card.isConnected)renderAlertEmail(card,next,false,next.email?'收件邮箱已保存。':'已移除邮箱并停止邮件提醒。');
    }catch(error){
      if(!card.isConnected)return;
      fields.disabled=false;
      status.classList.add('error');
      status.textContent=error.message||'邮箱保存失败，请重试。';
      input.focus();
    }finally{
      if(alertEmailWrite===request)alertEmailWrite=null;
    }
  }
}

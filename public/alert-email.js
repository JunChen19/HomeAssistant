'use strict';

let alertEmailWrite=null;

function focusAlertEmail(test=false){
  const card=app.querySelector('[data-alert-email]');
  if(!card)return;
  const edit=card.querySelector('[data-email-edit]');
  if(!test&&edit)return edit.click();
  const field=test?card.querySelector('[data-email-test]')||card.querySelector('[data-email-reason]')||card.querySelector('button'):
    card.querySelector('input,button');
  if(field?.dataset?.emailReason)field.textContent=field.dataset.emailReason;
  if(field)field.focus({preventScroll:true});
  else card.dataset.focusEmail=test?'test':'edit';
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
  const focus=card.dataset.focusEmail;
  if(focus){delete card.dataset.focusEmail;focusAlertEmail(focus==='test');}
}

function renderAlertEmail(card,settings,editing=false,message=''){
  const {email,configured,lastStatus,lastAt,canTest,provider}=settings;
  const ntfy=provider==='ntfy';
  const state=!configured?badge('待配置','quiet'):!email?badge('未开启','quiet'):
    lastStatus==='failed'?badge('发送失败','bad'):badge('已开启');
  const delivery={pending:'等待发送',sent:ntfy?'ntfy 已受理':'邮件服务已接收',failed:'上次发送失败'}[lastStatus];
  const preview=email&&!editing;
  const reason=!preview?'请先保存收件邮箱。':!configured?'请先在家庭服务器配置 SMTP 或 ntfy。':
    !canTest?'当前家庭服务暂不支持发送测试邮件。':'';
  card.innerHTML='<div class="row between"><h3>设备告警邮件</h3>'+state+'</div>'+
    '<div class="sub">通过邮件接收喂食机缺粮、饮水机缺水等告警。</div>'+
    (!configured?'<div class="email-warning sub">家庭服务器尚未配置 SMTP 或 ntfy。可先保存邮箱，配置后才会发送。</div>':
      ntfy?'<div class="sub">ntfy 代发 · 免费每天 5 封。请先在 ntfy 验证收件邮箱。</div>':'')+
    (preview?'<div class="row between email-address"><strong>'+esc(email[0]+'***'+email.slice(email.indexOf('@')))+'</strong>'+
      '<button type="button" data-email-edit>修改邮箱</button></div>'+
      (!reason?'<button type="button" class="link" data-email-test>发送测试邮件</button>':'')+
      (configured&&delivery?'<div class="sub">'+esc(delivery)+(lastAt?' · '+esc(when(lastAt)):'')+'</div>':''):
      '<form><fieldset><label for="alert-email">收件邮箱</label>'+
      '<input id="alert-email" type="email" placeholder="name@example.com" required maxlength="254" pattern=".+@.+[.].+" title="请输入完整的收件邮箱，如 name@example.com" autocomplete="off" autocapitalize="none" spellcheck="false">'+
      '<div class="actions"><button type="submit" class="primary">保存邮箱</button>'+
      (email?'<button type="button" data-email-cancel>取消</button><button type="button" class="link" data-email-remove>移除邮箱</button>':'')+
      '</div></fieldset></form>')+
    '<div class="sub" role="status" tabindex="-1"'+(reason?' data-email-reason="'+esc(reason)+'"':'')+'>'+esc(message)+'</div>';
  if(preview){
    const edit=card.querySelector('[data-email-edit]'),test=card.querySelector('[data-email-test]');
    edit.onclick=()=>renderAlertEmail(card,settings,true);
    if(test)test.onclick=async()=>{
      if(test.disabled||!confirm('向已保存的收件邮箱发送一封测试邮件？'+(ntfy?'这会使用一次 ntfy 邮件额度。':'')))return;
      const status=card.querySelector('[role="status"]');
      test.disabled=edit.disabled=true;
      status.classList.remove('error');
      status.textContent='正在发送测试邮件…';
      const request=alertEmailWrite=api('alert-email/test',{});
      try{
        const result=await request;
        status.textContent=result.message||'发信服务已受理，请检查收件箱和垃圾邮件。';
      }catch(error){
        status.classList.add('error');
        status.textContent=error.message||'测试邮件发送失败，请稍后重试。';
      }finally{
        test.disabled=edit.disabled=false;
        if(alertEmailWrite===request)alertEmailWrite=null;
      }
    };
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

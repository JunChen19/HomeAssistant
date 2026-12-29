import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {createContext,runInContext} from 'node:vm';

const source=readFileSync(new URL('../public/alert-email.js',import.meta.url),'utf8');

function panel(api){
  let html='',nodes={},confirmed=false,focused=false,scrolls=0;
  const card={
    isConnected:true,dataset:{},scrollIntoView(){scrolls++;},
    get innerHTML(){return html;},
    set innerHTML(next){
      html=next;
      nodes={'[role="status"]':{classList:{add(){},remove(){}}}};
      const reason=next.match(/data-email-reason="([^"]+)"/)?.[1];
      if(reason)nodes['[data-email-reason]']=Object.assign(nodes['[role="status"]'],{dataset:{emailReason:reason},focus(){focused='reason';}});
      if(next.includes('data-email-test'))nodes['[data-email-test]']={focus(){focused='test';}};
      if(next.includes('data-email-edit'))nodes['[data-email-edit]']={click(){this.onclick();}};
      if(next.includes('<form>')){
        nodes.form={querySelector:key=>nodes[key]};
        nodes.input=nodes['input,button']={value:'',focus(){focused=true;}};
        nodes.fieldset={};
        nodes['[data-email-remove]']={};
        nodes['[data-email-cancel]']={};
      }
      if(next.includes('重试'))nodes.button={};
    },
    querySelector:key=>nodes[key],
  };
  const context=createContext({
    api,card,app:{querySelector:()=>card},esc:String,when:String,badge:String,confirm:()=>confirmed,
  });
  runInContext(source,context);
  return {
    card,load:()=>context.loadAlertEmail(card),focus:test=>context.focusAlertEmail(test),focused:()=>focused,scrolls:()=>scrolls,
    test:answer=>{confirmed=answer;return nodes['[data-email-test]'].onclick();},
    status:()=>nodes['[role="status"]'].textContent,
    submit:value=>{
      nodes.input.value=value;
      return nodes.form.onsubmit({preventDefault(){},stopPropagation(){}});
    },
    remove:answer=>{confirmed=answer;return nodes['[data-email-remove]'].onclick();},
  };
}

test('email preferences show server readiness, mask the address, and confirm before removal',async()=>{
  const writes=[];
  const ui=panel(async(path,body)=>{
    assert.equal(path,'alert-email');
    if(body)writes.push(body.email);
    return {email:body?.email||'',configured:writes.length>1,lastAt:100,lastStatus:'sent'};
  });
  await ui.load();
  assert.match(ui.card.innerHTML,/尚未配置 SMTP/);
  await ui.submit(' demo@example.test ');
  assert.match(ui.card.innerHTML,/待配置/);
  assert.doesNotMatch(ui.card.innerHTML,/已开启|demo@example/);
  ui.focus();
  assert.ok(ui.focused());
  assert.equal(ui.card.querySelector('input').value,'demo@example.test');
  await ui.submit('other@example.test');
  assert.match(ui.card.innerHTML,/已开启/);
  assert.match(ui.card.innerHTML,/邮件服务已接收 · 100/);
  ui.focus();
  await ui.remove(false);
  assert.equal(writes.length,2);
  await ui.remove(true);
  assert.deepEqual(writes,['demo@example.test','other@example.test','']);
  assert.match(ui.card.innerHTML,/已移除邮箱/);
  assert.equal(ui.card.querySelector('input').value,'');
});

test('email errors preserve the draft and a pending save cannot be repeated',async()=>{
  let count=0;
  const ui=panel(async()=>{
    count++;
    if(count===2)return {email:'',configured:true};
    throw Error('保存失败');
  });
  await ui.load();
  assert.match(ui.card.innerHTML,/重试/);
  await ui.card.querySelector('button').onclick();
  const saving=ui.submit('demo@example.test');
  await ui.submit('demo@example.test');
  await saving;
  assert.equal(count,3);
  assert.equal(ui.card.querySelector('input').value,'demo@example.test');
  assert.equal(ui.card.querySelector('fieldset').disabled,false);
  assert.equal(ui.card.querySelector('[role="status"]').textContent,'保存失败');
});

test('a late response after leaving settings never fills or focuses another account’s form',async()=>{
  let resolve;
  const ui=panel(()=>new Promise(done=>{resolve=done;}));
  const loading=ui.load();
  ui.focus();
  ui.card.isConnected=false;
  resolve({email:'demo@example.test',configured:true});
  await loading;
  assert.doesNotMatch(ui.card.innerHTML,/example|已开启/);
  assert.equal(ui.focused(),false);
  assert.equal(ui.scrolls(),1);
});

test('ntfy shows its limits and a voice jump only focuses the test button until manual confirmation',async()=>{
  const calls=[];
  let resolve;
  const ui=panel(async(path,body)=>{
    calls.push(path);
    if(path==='alert-email')return {configured:true,email:'demo@example.test',provider:'ntfy',canTest:true,lastStatus:'sent'};
    assert.deepEqual(Object.keys(body),[]);
    return new Promise(done=>{resolve=done;});
  });
  const loading=ui.load();
  ui.focus(true);
  await loading;
  assert.equal(ui.focused(),'test');
  assert.match(ui.card.innerHTML,/ntfy 代发.*每天 5 封.*验证收件邮箱/);
  assert.match(ui.card.innerHTML,/ntfy 已受理/);
  assert.doesNotMatch(ui.card.innerHTML,/demo@example/);
  await ui.test(false);
  assert.deepEqual(calls,['alert-email']);
  const sending=ui.test(true);
  assert.equal(ui.card.querySelector('[data-email-edit]').disabled,true);
  await ui.test(true);
  resolve({message:'ntfy 已受理，请检查收件箱。'});
  await sending;
  assert.deepEqual(calls,['alert-email','alert-email/test']);
  assert.equal(ui.status(),'ntfy 已受理，请检查收件箱。');
  assert.equal(ui.card.querySelector('[data-email-edit]').disabled,false);
  ui.focus(false);
  assert.equal(ui.card.querySelector('input').value,'demo@example.test');
  assert.doesNotMatch(ui.card.innerHTML,/发送测试邮件/);
});

test('SMTP test failures keep the saved mailbox and allow a retry',async()=>{
  let count=0;
  const ui=panel(async path=>{
    if(path==='alert-email')return {email:'demo@example.test',configured:true,canTest:true};
    if(!count++)throw Error('暂时无法发送，请稍后重试。');
    return {};
  });
  await ui.load();
  assert.doesNotMatch(ui.card.innerHTML,/ntfy/);
  await ui.test(true);
  assert.equal(ui.status(),'暂时无法发送，请稍后重试。');
  await ui.test(true);
  assert.match(ui.status(),/已受理.*检查收件箱/);
  assert.equal(count,2);
});

test('test email navigation explains missing addresses, unconfigured senders and older servers',async()=>{
  for(const [settings,reason] of [
    [{email:'',configured:true,canTest:true},/先保存收件邮箱/],
    [{email:'demo@example.test',configured:false,canTest:true},/配置 SMTP 或 ntfy/],
    [{email:'demo@example.test',configured:true},/暂不支持/],
  ]){
    const ui=panel(async()=>settings);
    await ui.load();
    assert.equal(ui.card.querySelector('[data-email-test]'),undefined);
    ui.focus(true);
    assert.equal(ui.focused(),'reason');
    assert.match(ui.status(),reason);
  }
});

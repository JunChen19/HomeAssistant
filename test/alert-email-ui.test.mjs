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
    card,load:()=>context.loadAlertEmail(card),focus:()=>context.focusAlertEmail(),focused:()=>focused,scrolls:()=>scrolls,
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

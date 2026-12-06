export function bindBrowserStatus(document,runtime) {
  let reloading=false;
  const status=document.querySelector('#state'),error=document.querySelector('#error'),version=document.querySelector('#version'),reload=document.querySelector('#reload');
  async function refresh(action='status') {
    try {
      const state=await runtime.sendMessage({action});if(reloading)return;
      status.textContent=state.connected?(state.paused?'Connected · paused':'Connected · ready for your agent'):'Local bridge is not connected';
      version.textContent=state.version?'Loaded extension '+state.version:'';error.textContent=state.error??'';
    }catch(e){if(!reloading)error.textContent=e.message;}
  }
  for(const button of document.querySelectorAll('[data-action]'))button.addEventListener('click',()=>refresh(button.dataset.action));
  reload.addEventListener('click',()=>{
    if(reloading)return;reloading=true;reload.disabled=true;error.textContent='';status.textContent='Reloading OpenSky Browser…';
    try{runtime.reload();}catch(e){reloading=false;reload.disabled=false;error.textContent=e.message;void refresh();}
  });
  let handoffTab,handoffId;
  const handoff=document.querySelector('#handoff');
  async function refreshHandoff() {
    if(!handoff)return;
    try {
      const state=await runtime.sendMessage({action:'handoff_status'});
      handoff.hidden=!state.pending;
      handoffTab=state.pending?state.tab_id:undefined;
      handoffId=state.handoff_id;
      handoff.querySelector('#handoff-message').textContent=state.pending?state.message:'';
    } catch(e) {error.textContent=e.message;}
  }
  for(const button of document.querySelectorAll('[data-handoff]'))button.addEventListener('click',async()=>{
    button.disabled=true;
    try {
      const result=await runtime.sendMessage({action:button.dataset.handoff,tab_id:handoffTab,handoff_id:handoffId});
      if(!result.ok)error.textContent=result.error??'OpenSky could not update the handoff.';
      await refreshHandoff();
    } catch(e) {error.textContent=e.message;}
    finally{button.disabled=false;}
  });
  void refresh();void refreshHandoff();
  return {refresh};
}
if(typeof document!=='undefined'&&typeof chrome!=='undefined')bindBrowserStatus(document,chrome.runtime);

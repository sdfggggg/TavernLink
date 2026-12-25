const $=id=>document.getElementById(id);
let state=null,running=false,ended=false;
function render(data) {
    state=data;
    const {view:v,list,ip}=data;
    if(!$('nic').options.length){
        for(const n of list) $('nic').add(new Option(n.name+' · '+n.ip,n.ip));
        if(!list.length) $('nic').add(new Option('未发现局域网，请联网后重启',''));
        if(ip)$('nic').value=ip;
    }
    $('start').textContent=ip?'切换网络':'启动配对';
    $('start').disabled=!$('nic').value || $('nic').value===ip;
    $('idle').hidden=!!v;$('running').hidden=!v;
    $('badge').textContent=!v?'未启动':v.request?'请核对数字':v.connected?'手机已连接':v.paired?'等待分享':'等待手机';
    $('badge').classList.toggle('on',!!v);
    $('scan').hidden=!data.qr;
    $('quick').hidden=!!(v?.request||v?.paired||v?.connected);
    const old=$('old').checked;
    $('qrnote').textContent=!v?'启动配对后，可用手机相机扫码。':old?'填写左侧 IP，扫码复制文字，粘贴到旧版配对码框。':'用系统相机扫码，复制整段文字，粘贴到手机插件的 IP 框。';
    const img=old?data.legacy:data.qr;
    if(img && $('qr').getAttribute('src')!==img)$('qr').src=img;
    if(!img)$('qr').removeAttribute('src');
    if(!v)return;
    $('ip').textContent=ip;
    $('pairTitle').textContent=v.verified?'已验证配对，尚未分享':'已允许这台手机';
    $('progress').textContent=v.progress||'请在手机点「数字相同，继续分享」。若手机已重载或断开，请重新发起配对。';
    const mode=v.request?'request':v.connected?'online':v.paired?'paired':'wait';
    for(const k of ['request','online','paired','wait']) $(k).hidden=k!==mode;
    if(v.request){
        $('digits').textContent=v.request.digits.slice(0,3)+' '+v.request.digits.slice(3);
        $('peer').textContent='来自 '+v.request.peer+' · 剩余 '+Math.max(0,Math.ceil((v.request.until-Date.now())/1000))+' 秒';
    }
    $('card').textContent=v.card||'未分享';
    $('book').textContent=v.world?v.world+' · '+v.entries+' 条':'未分享';
    $('hits').textContent=v.hits?(v.hits.map(x=>'#'+x).join('、')||'本次未命中'):'暂无记录';
    $('proposal').textContent=v.waiting?'等待手机确认':({applied:'已写入并核对',uncertain:'请检查手机数据',rejected:'已拒绝'})[v.last]||'暂无提案';
}
async function api(action='state',extra={}){
    if(running||ended)return;
    running=true;
    try{
        const r=await fetch('/control',{method:'POST',headers:{'X-Tavern':'panel','Content-Type':'application/json'},body:JSON.stringify({action,...extra})});
        const data=await r.json();
        if(!r.ok)throw Error(data.error);
        if(action!=='state'||$('error').dataset.network)$('error').hidden=true;
        if(data.closed){ended=true;document.querySelector('main').textContent='服务已退出，可以关闭窗口。';window.close();return;}
        render(data);
    }catch(e){
        $('error').textContent=action==='state'?'管理服务已关闭，请重新运行 Start.cmd。':e.message;
        $('error').dataset.network=action==='state'?'1':'';
        $('error').hidden=false;
    }finally{running=false;}
}
$('nic').onchange=$('old').onchange=()=>render(state);
$('start').onclick=()=>api('start',{ip:$('nic').value});
$('reset').onclick=()=>api('start',{ip:state.ip});
$('exit').onclick=()=>api('exit');
$('stop').onclick=()=>api('stop');
for (const k of ['allow','deny']) $(k).onclick=()=>api('decide',{id:state.view.request.id,yes:k==='allow'});
function copy(id,content){
    $(id).onclick=async()=>{
        const prev=$(id).textContent;
        try{await navigator.clipboard.writeText(content());$(id).textContent='已复制';}
        catch{$(id).textContent='复制失败，请手动复制';}
        setTimeout(()=>$(id).textContent=prev,1500);
    };
}
copy('copy',()=>state.ip);
copy('copyCode',()=>$('old').checked?state.code:'TL1|'+state.view.address+'|'+state.code);
copy('prompt',()=>'请阅读 Tavern Link 目录中的 AGENT.md，执行 node agent.mjs inspect，核对角色卡和世界书实际触发情况。先报告问题，修改前等我确认。');
api();setInterval(()=>api(),1200);

import {check,copy,privateIP,randomId,importKey,seal,open,diffs} from './shared.js';
import {current,collect,apply,observe} from './host.js';
import {ephemeral,commit,compare} from './pair.js';

function mount(root) {
    const box = document.createElement('div');
    box.id='tavern-link';
    box.className='extension_container';
    box.innerHTML='<details><summary>局域网调试 · Tavern Link 1.1.2 <small data-el="badge">未连接</small></summary>'+
        '<section><b>01　配对电脑</b>'+
        '<input class="text_pole" data-el="host" placeholder="输入电脑 IP 或粘贴扫码结果" autocomplete="off">'+
        '<small data-el="hint">电脑打开 Start.cmd，输入 IP 即可。默认端口 8177。</small>'+
        '<details data-el="legacy"><summary>兼容旧版或命令行</summary><input class="text_pole" data-el="code" type="password" autocomplete="off" placeholder="粘贴配对码"></details>'+
        '<b>02　选择本次分享的内容</b><button data-el="list">刷新角色与书单</button>'+
        '<label><input type="checkbox" data-el="card"> <span data-el="name"></span></label>'+
        '<label>世界书<select data-el="book"></select></label>'+
        '<label><input type="checkbox" data-el="live"> 试聊时实时分享该书命中编号</label>'+
        '<label>聊天正文<select data-el="count"><option value="0">不分享</option><option value="4">最近 4 条</option><option value="12">最近 12 条</option></select></label>'+
        '<small>电脑会保存所选内容。世界书包含最近一次全局激活中属于该书的编号。每次写回均需在此确认。</small>'+
        '<div class="tl-row"><button class="tl-main" data-el="connect">连接并分享</button><button data-el="stop" disabled>断开</button></div>'+
        '<div data-el="state" role="status">先在电脑启动 Tavern Link。仅在可信局域网内使用。</div>'+
        '<div data-el="verify" hidden><strong data-el="digits"></strong><p>请对照电脑上的数字。两边相同，先点电脑上的「允许」，再点下方按钮。</p><button class="tl-main" data-el="match">数字相同，继续分享</button></div>'+
        '<div data-el="review" hidden><b>03　核对修改</b><div data-el="reason"></div><div data-el="diff"></div>'+
        '<div class="tl-row"><button data-el="reject">拒绝</button><button class="tl-main" data-el="accept">确认写入</button></div></div></section></details>';
    for (const b of box.querySelectorAll('button')) b.type='button';
    root.append(box);
    const ui = Object.fromEntries(Array.from(box.querySelectorAll('[data-el]'),e=>[e.dataset.el,e]));
    let session = null, shown = null, busy = false, paired=null;
    try {ui.host.value=localStorage.getItem('tavernlink.lastAddress')||'';}catch{}
    ui.host.oninput=()=>{
        paired=null;ui.code.value='';
        const qr=/^TL1\|([\d.:]+)\|([0-9a-f]{32})$/i.exec(ui.host.value.trim());
        if(qr){ui.host.value=qr[1];ui.code.value=qr[2];}
        ui.hint.textContent=qr?'已识别二维码，选择内容后点连接。':'只需填写电脑 IP，无需输入配对码。';
    };
    ui.code.oninput=()=>{paired=null;};
    const status = (text,badge) => {ui.state.textContent=text; ui.badge.textContent=badge;ui.state.dataset.error='';};
    const stages={pair:'配对',hello:'验证加密连接',scope:'检查分享范围',card:'读取角色卡',book:'读取世界书',messages:'读取聊天',upload:'上传快照'};
    const message = e => String(e?.message || e).slice(0,230);
    const lock = () => {
        for (const k of ['list','card','host','code','book','count','live']) ui[k].disabled = !!session;
        if (!session && !shown?.avatar) ui.card.disabled = true;
        ui.stop.disabled = (!session && !paired) || (busy && !session?.cancel);
        ui.stop.textContent=session?.cancel?'取消配对':'断开';
        ui.connect.disabled = busy || !!session?.proposal || !!session?.result;
        ui.connect.textContent = busy?'处理中…':session?'重新分享':paired?'重试分享':'连接并分享';
        ui.accept.disabled=ui.reject.disabled=busy || !!session?.result;
        ui.review.hidden = !session?.proposal || !!session?.result;
    };
    function list() {
        shown=current();
        ui.name.textContent = shown.avatar?'当前角色卡 · '+shown.name:'请打开单人角色聊天后刷新';
        ui.card.checked = !!shown.avatar;
        ui.book.replaceChildren(new Option('不分享世界书',''));
        for (const name of new Set([shown.bound,...shown.books].filter(Boolean)))
            ui.book.add(new Option(name+(name===shown.bound?' · 角色主书':''),name));
        ui.book.value = shown.bound || '';
        lock();
    }
    ui.list.onclick=list;
    list();
    box.querySelector('details').addEventListener('toggle',e=>{if(e.target.open && !session && !paired) list();});
    async function exchange(s,body) {
        const nonce=randomId();
        const data=await seal(s.key,{...body,nonce,sid:s.sid,seq:++s.seq},'phone');
        const control=new AbortController();
        const timer=setTimeout(()=>control.abort(),30000);
        try {
            const r=await fetch('/proxy/'+encodeURIComponent(s.url),{method:'POST',
                headers:{'Content-Type':'text/plain'},body:data,signal:control.signal});
            check(r.ok,r.status===403?'配对失败，请检查配对码和酒馆端点授权':'电脑连接失败 HTTP '+r.status);
            const answer=await open(s.key,await r.text(),'pc');
            check(answer.nonce===nonce,'响应不匹配');
            // 1.1 desktops authenticate the probe but do not implement hello.
            if(body.type==='hello' && !answer.ok && answer.error==='分享已结束或已被替换')return {version:1};
            check(answer.ok,answer.error || '连接已失效');
            return answer;
        } finally {clearTimeout(timer);}
    }
    function stop(note) {
        const s=session;
        session=null;
        if (s) {
            clearTimeout(s.timer);
            if (typeof s.unsubscribe==='function') Promise.resolve().then(s.unsubscribe).catch(()=>{});
            if (s.ready) exchange(s,{type:'bye'}).catch(()=>{});
        }
        busy=false;paired=null;
        ui.diff.replaceChildren(); ui.reason.textContent='';
        lock(); status(note,'未连接');
    }
    ui.stop.onclick=()=>{
        ui.code.value='';paired=null;
        if(session?.cancel) return session.cancel();
        stop('已停止分享，电脑上的快照与备份仍保留。');
    };
    async function pairPC(s) {
        const local=await ephemeral();
        async function send(data){
            const abort=new AbortController();
            const timeout=setTimeout(()=>abort.abort(),30000);
            try {
                const r=await fetch('/proxy/'+encodeURIComponent(s.url.replace(/sync$/,'pair')),
                    {method:'POST',body:JSON.stringify(data),headers:{'Content-Type':'text/plain'},signal:abort.signal});
                check(r.ok,r.status===404?'请用新版电脑端 Start.cmd 启动图形界面':r.status===409?'电脑已连接其他手机，请在电脑重置配对':'配对未完成，请检查电脑地址、授权或稍后重试');
                return await r.json();
            } finally {clearTimeout(timeout);}
        }
        const {id,pub}=await send({action:'begin',commit:await commit(local.pub)});
        const result=await compare(local,pub,id,true);
        await send({action:'reveal',id,pub:local.pub});
        ui.digits.textContent=result.digits.slice(0,3)+' '+result.digits.slice(3);
        ui.verify.hidden=false;
        status('核对数字后再分享，当前尚未发送内容。','等待确认');
        try {
            await new Promise((resolve,reject)=>{
                const timer=setTimeout(()=>{reject(Error('配对已过期，请重试'));},90000);
                s.cancel=()=>{clearTimeout(timer);reject(Error('已取消配对'));};
                ui.match.disabled=false;
                ui.match.onclick=async()=>{
                    if(ui.match.disabled)return;
                    ui.match.disabled=true;
                    try {
                        while(s.cancel && session===s){
                            const ack=await send({action:'status',id});
                            if(!s.cancel || session!==s)return;
                            if(ack.ready){clearTimeout(timer);resolve();return;}
                            if(!ack.pending)throw Error('电脑已拒绝或请求过期');
                            status('手机已确认，请在电脑上点「允许」，随后自动继续。','等待电脑');
                            await new Promise(ok=>setTimeout(ok,1000));
                        }
                    } catch(e){clearTimeout(timer);reject(e);}
                };
                lock();
            });
        } catch(e){send({action:'cancel',id}).catch(()=>{});throw e;}
        finally {ui.verify.hidden=true;ui.match.onclick=null;s.cancel=null;lock();}
        return result.key;
    }
    function preview(s,p) {
        const changes=diffs(s.snap,p);
        ui.reason.textContent=(p.target==='card'?s.snap.card.name:s.snap.world.name)+' · '+p.reason;
        ui.diff.replaceChildren();
        for (const item of changes) {
            const title=document.createElement('strong');
            title.textContent=(item.uid===null?'角色卡':'条目 #'+item.uid)+' / '+item.key;
            ui.diff.append(title);
            for (const key of ['before','after']) {
                const pre=document.createElement('pre');
                pre.className='tl-'+key;
                const v=item[key];
                pre.textContent=(key==='before'?'原文　':'改为　')+(typeof v==='string'?(v || '（空）'):JSON.stringify(v));
                ui.diff.append(pre);
            }
        }
        s.proposal=p;
        lock(); status('请核对下方 '+changes.length+' 处改动。确认前先关闭其他编辑器。','待确认');
        window.toastr?.info('请到扩展设置 → 局域网调试，核对 Agent 提案。','Tavern Link');
    }
    const schedule = (s,ms=2300) => {
        if (session!==s) return;
        clearTimeout(s.timer);
        s.timer=setTimeout(()=>tick(s),ms);
    };
    async function tick(s) {
        if (session!==s) return;
        if (busy || document.hidden) return schedule(s);
        if (Date.now()>s.end && !s.result) return stop('30 分钟分享已结束，请重新配对');
        const now=current();
        if (!s.result && (now.avatar!==s.scope.avatar || now.chat!==s.scope.chat)) return stop('角色或聊天已切换，分享已停止');
        const sending=s.result;
        try {
            const observation=s.observation;
            const reply=await exchange(s,sending || {type:'poll',base:s.snap.base,observation});
            if (session!==s || busy) return;
            if (!sending && observation && s.observation===observation) {
                s.observation=null;
                s.snap.activation=observation;
            }
            s.errors=0;
            if (sending) {
                s.result=null; s.proposal=null;
                if (sending.status==='uncertain') return stop('操作未能确认。'+s.note+' 请核对手机数据后重新分享。');
                s.label=sending.status==='applied'?'已写入并读回验证。请试聊后点「重新分享」。':'已拒绝提案，未写入。';
                lock();
            }
            if (!s.proposal && reply.proposal && !sending) preview(s,reply.proposal);
            else if (!s.proposal) status(s.label,'已连接');
            else status('等待你核对下方改动','待确认');
        } catch(e) {
            if (session!==s || busy) return;
            s.errors++;
            if (s.errors>=4) return stop((s.result?'请核对手机写入状态，回执未确认。':'')+message(e)+'，请重新连接');
            status((s.result?'正在补发回执。':'')+message(e)+'，正在重试…','重试中');
        } finally {schedule(s,s.errors?5000:2300);}
    }
    ui.connect.onclick=async()=>{
        if (busy) return;
        let stage='pair',verified=false,modern=false;
        const step=k=>{stage=k;status(stages[k]+'…',verified?'已配对':'连接中');};
        try {
            const previous=paired;
            if (session) stop('更新中');
            const host=ui.host.value.trim().replace(/^http:\/\//i,'').replace(/\/$/,'');
            const [ip,port='8177',...rest]=host.split(':');
            check(privateIP(ip) && !rest.length && /^\d{1,5}$/.test(port) && +port>0 && +port<=65535,'请填写电脑的局域网 IPv4 地址和端口');
            const scope={avatar:shown.avatar,chat:shown.chat,card:ui.card.checked,book:ui.book.value,count:Number(ui.count.value)};
            busy=true;
            const s=session={scope,url:'http://'+ip+':'+port+'/sync',seq:0,errors:0,end:Date.now()+1800000};
            lock(); status('正在读取所选内容。首次使用请核对并允许电脑地址。','配对中');
            const address=ip+':'+port;
            s.key=previous?.address===address?previous.key:ui.code.value.trim()?await importKey(ui.code.value):await pairPC(s);
            s.sid=randomId();
            step('hello');
            modern=(await exchange(s,{type:'hello'})).version===2;
            verified=true;
            paired={address,key:s.key};ui.code.value='';
            try{localStorage.setItem('tavernlink.lastAddress',address);}catch{}
            let timeout;
            try{
                s.snap=await Promise.race([collect(scope,k=>{if(session===s)step(k);}),
                    new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('读取超时，请关闭编辑器后重试')),30000);})]);
            }finally{clearTimeout(timeout);}
            step('upload');
            const json=JSON.stringify(s.snap);
            if(modern && json.length>16000){
                check(new TextEncoder().encode(json).length<7000000,'快照超过 7 MB，请缩小分享范围');
                const total=Math.ceil(json.length/16000);
                for(let i=0;i<total;i++){
                    status('上传快照 '+(i+1)+' / '+total,'已配对');
                    await exchange(s,{type:'part',i,total,text:json.slice(i*16000,(i+1)*16000)});
                }
                await exchange(s,{type:'finish'});
            }else await exchange(s,{type:'share',snap:s.snap});
            s.ready=true;
            s.label='已分享'+(scope.card?'角色卡 ':'')+(scope.book?'《'+scope.book+'》 '+Object.keys(s.snap.world.entries).length+' 条 ':'')+(scope.count?'及最近聊天':' · 未分享聊天')+'。试聊后请重新分享。';
            if (scope.book && ui.live.checked) {
                try {
                    s.unsubscribe=await observe(scope,batch=>{
                        if (s===session && Date.now()<s.end && !busy && !s.result) s.observation=batch;
                    });
                    s.label=s.label.replace('试聊后请重新分享。','实时观察已开启，仅自动更新命中编号。');
                } catch {s.label+=' 当前无法实时观察。';}
            }
            if(s.snap.world?.readOnly)s.label+=' 其中 '+s.snap.world.readOnly+' 条编号异常，仅供查看。';
            busy=false; lock(); status(s.label,'已连接'); schedule(s);
        } catch(e) {
            const detail=stages[stage]+'失败 · '+message(e);
            const saved=verified?paired:null;
            if(verified && modern && session)exchange(session,{type:'issue',stage}).catch(()=>{});
            ui.code.value='';stop(detail);
            paired=saved;lock();
            status(detail+(saved?'。可调整选择后重试，无需重新配对。':''),saved?'已配对 · 分享失败':stages[stage]+'失败');
            ui.state.dataset.error='yes';
            ui.state.scrollIntoView?.({block:'nearest'});
            window.toastr?.error?.(stages[stage]+'失败，请查看插件内的详细提示。','Tavern Link');
        }
    };
    async function decide(accept) {
        const s=session;
        if (busy || !s?.proposal || s.result) return;
        busy=true; lock(); clearTimeout(s.timer);
        const p=s.proposal;
        let statusCode='rejected';
        try {
            if (accept) {
                check(s.errors===0,'连接异常');
                status('正在重新核对原文并写入…','保存中');
                const actual=await apply(s.scope,s.snap,p,()=>session===s && Date.now()<s.end);
                s.observation=null;
                s.snap={...s.snap,[p.target]:copy(actual),base:randomId(),captured:new Date().toISOString()};
                if (s.snap.activation) s.snap.activation={state:'retest_required'};
                statusCode='applied';
            }
        } catch(e) {s.note=message(e);statusCode='uncertain';}
        s.result={type:'result',id:p.id,status:statusCode};
        if (statusCode==='applied') s.result.snap=s.snap;
        busy=false;lock();status(statusCode==='uncertain'?s.note:'正在发送回执…','同步中'); schedule(s,0);
    }
    ui.accept.onclick=()=>decide(true);
    ui.reject.onclick=()=>decide(false);
}
function init() {
    if (document.getElementById('tavern-link')) return;
    const root=document.querySelector('#extensions_settings2, #extensions_settings');
    if (root && window.SillyTavern?.getContext) mount(root);
    else if (attempts++<120) setTimeout(init,500);
}
let attempts=0;
init();

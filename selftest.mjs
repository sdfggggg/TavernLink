// Offline integration test. Uses only a loopback listener and generated test data.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile,spawnSync} from 'node:child_process';
import {promisify} from 'node:util';
import {copy,randomId,importKey,seal,open,diffs} from './shared.js';
import {collect,apply,observe} from './host.js';
import {ephemeral,commit,compare} from './pair.js';
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'tl-test-'));
process.env.TAVERN_LINK_DATA=tmp;
const {serve}=await import('./pc/server.mjs');
const {run}=await import('./agent.mjs');
const net=globalThis.fetch;
let server;
try {
    const code=randomId(),key=await importKey(code);
    server=await serve('127.0.0.1',0,code,m=>{if(m.startsWith('安装源'))console.log(m);});
    const url='http://127.0.0.1:'+server.address().port;
    await promisify(execFile)('git',['clone','--depth=1',url+'/TavernLink.git',path.join(tmp,'clone')],{windowsHide:true});
    assert.ok(fs.existsSync(path.join(tmp,'clone','manifest.json')));
    for (const name of ['index.js','host.js','style.css','shared.js','manifest.json','pair.js']) {
        assert.equal(fs.readFileSync(path.join(tmp,'clone',name),'utf8').replaceAll('\r',''),
            fs.readFileSync(new URL('./'+name,import.meta.url),'utf8').replaceAll('\r',''));
    }
    assert.equal((await net(url+'/snapshot.json')).status,404);
    console.log('PASS  Git shallow clone and private routes');
    const card={avatar:'demo.png',name:'林',description:'原文',data:{description:'原文',extensions:{world:'夜市',custom:'preserve'}}};
    let book={entries:{7:{uid:7,key:['夜市'],content:'灯',comment:'开场',disable:false,custom:42}},
        originalData:{entries:[{id:7,keys:['夜市']}]},future:true};
    let cached=copy(book);
    const c={characters:[card],characterId:0,chatId:'demo',chat:[{mes:'private'}],getWorldInfoNames:()=>['夜市'],
        getRequestHeaders:()=>({}),loadWorldInfo:async()=>copy(cached),
        saveWorldInfo:async(name,d,now)=>{assert.equal(name,'夜市');assert.equal(now,true);book=copy(d);cached=copy(d);}};
    globalThis.window={SillyTavern:{getContext:()=>c},__TAURITAVERN__:{api:{worldInfo:{getLastActivation:async()=>({
        entries:[{world:'夜市',uid:7,content:'secret'},{world:'其他',uid:1}],timestampMs:13})}}}};
    globalThis.document={getElementById:()=>null,querySelector:()=>null};
    globalThis.fetch=async(p,init)=>{
        const b=JSON.parse(init.body);
        if(p==='/api/characters/get') {assert.equal(b.avatar_url,card.avatar);return Response.json(card);}
        if(p==='/api/worldinfo/get') {assert.equal(b.name,'夜市');return Response.json(book);}
        if(p==='/api/characters/merge-attributes') {
            assert.equal(b.avatar,card.avatar);Object.assign(card.data,b.data);
            card.description=b.description;return Response.json({ok:true});
        }
        throw Error(p);
    };
    const scope={card:true,avatar:card.avatar,chat:'demo',book:'夜市',count:0};
    let snap=await collect(scope);
    const originalBook=book;
    book={entries:{...book.entries,12:{uid:15,content:'错位'},'001':{uid:1,content:'前导零'},
        '9999999999999999':{uid:'9999999999999999',content:'长编号'},x:null,y:{uid:15,content:'重复'}}};
    const mixed=await collect(scope);
    assert.equal(mixed.world.readOnly,5);
    assert.equal(mixed.world.entries[7].content,'灯');
    assert.equal(mixed.world.entries['readonly-1'].triggerUid,null);
    assert.throws(()=>diffs(mixed,{base:mixed.base,target:'world',reason:'测试',changes:{'readonly-1':{content:'禁止写回'}}}));
    book=originalBook;
    console.log('PASS  mixed world IDs remain readable, ambiguous writes blocked');
    assert.equal(snap.messages,undefined);assert.deepEqual(snap.activation.uids,['7']);
    assert.ok(!JSON.stringify(snap).includes('secret'));
    assert.equal((await collect({...scope,count:4})).messages.length,1);
    assert.equal((await collect({...scope,card:false})).card,undefined);
    assert.equal((await collect({...scope,book:''})).world,undefined);
    const post=async data=>net(url+'/sync',{method:'POST',body:data});
    const sid=randomId();let seq=0,last;
    async function send(m) {
        const nonce=randomId();
        last=await seal(key,{sid,nonce,seq:++seq,...m},'phone');
        const r=await post(last);
        assert.equal(r.status,200);
        const a=await open(key,await r.text(),'pc');
        assert.equal(a.nonce,nonce);assert.equal(a.ok,true,a.error);return a;
    }
    assert.equal((await post(await seal(await importKey(randomId()),{sid},'phone'))).status,403);
    await send({type:'share',snap});
    assert.equal((await open(key,await (await post(last)).text(),'pc')).ok,false);
    assert.equal(run('inspect').rows[0].lastHit,true);
    let handler,batch;
    window.__TAURITAVERN__.api.worldInfo.subscribeActivations=async f=>{handler=f;return ()=>{handler=null;};};
    const unsub=await observe(scope,v=>{batch=v;});
    handler({entries:[{world:'未选中',uid:77,content:'private'}]});
    assert.deepEqual(batch.uids,[]);
    await send({type:'poll',base:snap.base,observation:batch});
    assert.equal(run('inspect').rows[0].lastHit,false);
    handler({entries:[{world:'夜市',uid:7,content:'private'}]});
    await send({type:'poll',base:snap.base,observation:batch});
    assert.equal(run('inspect').rows[0].lastHit,true);
    assert.equal(run('inspect').activation.state,'live');
    unsub();assert.equal(handler,null);
    console.log('PASS  live activation filters and unsubscribe');
    console.log('PASS  scoped sharing, AES-GCM, replay and wrong key');
    const p={base:snap.base,target:'world',reason:'测试',changes:{7:{key:['夜市','灯会'],disable:true}}};
    assert.throws(()=>diffs(snap,{...p,changes:{7:{uid:18}}}));
    assert.throws(()=>diffs(snap,{...p,changes:{7:{key:'test'}}}));
    assert.throws(()=>diffs(snap,{...p,changes:JSON.parse('{"__proto__":{"x":1}}')}));
    assert.throws(()=>diffs(snap,{...p,base:randomId()}));
    cached.entries[7].custom=43;
    await assert.rejects(()=>apply(scope,snap,p,()=>true),/变化/);cached=copy(book);
    c.chatId='new';await assert.rejects(()=>apply(scope,snap,p,()=>true),/切换/);c.chatId='demo';
    console.log('PASS  stale data, switched chat and invalid fields');
    async function confirm(id,accept=true) {
        const {proposal}=await send({type:'poll',base:snap.base});
        assert.equal(proposal.id,id);
        if (!accept) return send({type:'result',id,status:'rejected'});
        const actual=await apply(scope,snap,proposal,()=>true);
        snap={...snap,base:randomId(),[proposal.target]:actual};
        const msg={type:'result',id,status:'applied',snap};
        await send(msg);await send(msg);
        assert.equal(run('status').last.status,'applied');
    }
    await confirm(run('propose',p).id,false);
    assert.equal(run('status').last.status,'rejected');
    const proposed=run('propose',p);assert.throws(()=>run('propose',p));
    await confirm(proposed.id);
    assert.equal(book.entries[7].custom,42);assert.equal(book.future,true);
    assert.deepEqual(book.originalData.entries[0].keys,['夜市','灯会']);
    assert.equal(book.originalData.entries[0].enabled,false);
    await confirm(run('undo',{id:proposed.id}).id);
    assert.deepEqual(book.entries[7].key,['夜市']);
    await confirm(run('propose',{base:snap.base,target:'card',changes:{description:'新文'},reason:'测试'}).id);
    assert.equal(card.data.description,'新文');assert.equal(card.data.extensions.custom,'preserve');
    console.log('PASS  reject, backup, world edit, undo, card merge and duplicate receipt');
    const requests=['initialize','tools/list','tools/call'].map((method,id)=>JSON.stringify({id,jsonrpc:'2.0',method,
        params:method==='tools/call'?{name:'tavern_read',arguments:{part:'entry',uid:'7'}}:{}})).join('\n')+'\n';
    const r=spawnSync(process.execPath,[fileURLToPath(new URL('./agent.mjs',import.meta.url)),'mcp'],{input:requests,encoding:'utf8',windowsHide:true});
    assert.equal(r.status,0,r.stderr);
    const lines=r.stdout.trim().split('\n').map(x=>JSON.parse(x));
    assert.equal(lines[1].result.tools.length,5);
    assert.equal(JSON.parse(lines[2].result.content[0].text).entry.uid,7);
    await send({type:'bye'});assert.equal(run('status').online,false);
    console.log('PASS  MCP stdio and disconnect');
    const {panel}=await import('./pc/gui.mjs');
    const gui=await panel(0,{networks:[{name:'Virtual',ip:'127.0.0.1'}],lanPort:0});
    const control=async(action,args={})=>{
        const r=await net(gui.origin+'/control',{method:'POST',headers:{Origin:gui.origin,'X-Tavern':'panel'},body:JSON.stringify({action,...args})});
        assert.equal(r.status,200);return r.json();
    };
    try{
        assert.equal((await net(gui.origin+'/control',{method:'POST'})).status,403);
        const initial=await control('start',{ip:'127.0.0.1'});
        assert.ok(initial.qr.startsWith('data:image/svg+xml;base64,'));
        const local='http://'+initial.view.address;
        const call=(m)=>net(local+'/pair',{method:'POST',body:JSON.stringify(m)});
        const phone=await ephemeral();
        const init=await (await call({action:'begin',commit:await commit(phone.pub)})).json();
        const {id,pub}=init;
        const result=await compare(phone,pub,id,true);
        const reveal={action:'reveal',id,pub:phone.pub};
        assert.equal((await call(reveal)).status,200);
        assert.equal((await call(reveal)).status,403);
        const ui=await control('state');
        assert.equal(ui.view.request.digits,result.digits);assert.equal(ui.qr,null);
        const upload=async()=>net(local+'/sync',{method:'POST',body:await seal(result.key,{sid:randomId(),seq:1,nonce:randomId(),type:'share',snap},'phone')});
        assert.equal((await upload()).status,403);
        await control('decide',{id,yes:true});
        assert.equal((await (await call({action:'status',id})).json()).ready,true);
        assert.equal((await upload()).status,200);
        assert.equal((await control('state')).view.connected,true);
        const attempt=randomId();
        let n=0;
        async function sendPart(payload) {
            const nonce=randomId();
            const body=await seal(result.key,{sid:attempt,seq:++n,nonce,...payload},'phone');
            const response=await net(local+'/sync',{method:'POST',body});
            const answer=await open(result.key,await response.text(),'pc');
            assert.equal(answer.nonce,nonce);
            return answer;
        }
        assert.equal((await sendPart({type:'hello'})).version,2);
        assert.equal((await sendPart({type:'issue',stage:'book'})).ok,true);
        assert.match((await control('state')).view.progress,/世界书/);
        const next={base:randomId(),card:{name:'示例',description:'文'.repeat(46000)}};
        const parts=JSON.stringify(next).match(/[\s\S]{1,16000}/g);
        assert.equal((await sendPart({type:'finish'})).ok,false);
        for(let i=0;i<parts.length;i++){
            assert.equal((await sendPart({type:'part',text:parts[i],i,total:parts.length})).ok,true);
            assert.equal(run('status').base,snap.base);
        }
        assert.equal((await sendPart({type:'finish'})).ok,true);
        assert.deepEqual(run('read',{part:'card'}),next);
        console.log('PASS  verified channel, failure stage and complete-only snapshot upload');
        await control('stop');
        console.log('PASS  desktop panel, isolated control, QR, numeric match and consent');
    }finally{await control('exit');}
} finally {
    globalThis.fetch=net;
    if(server) await new Promise(ok=>{server.close(ok);server.closeAllConnections();});
    fs.rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}

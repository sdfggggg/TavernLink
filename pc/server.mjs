import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createInterface} from 'node:readline/promises';
import {pathToFileURL} from 'node:url';
import {root,dir,save,read,exists,pending,file} from './files.mjs';
import {pairing} from '../pair.js';
import {check,diffs,idOK,importKey,seal,open,privateIP,randomId,object} from '../shared.js';

function installer() {
    const repo=fs.mkdtempSync(path.join(os.tmpdir(),'TavernLink-'));
    const clean=()=>fs.rmSync(repo,{recursive:true,force:true,maxRetries:2});
    const env={...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:path.join(repo,'.no-config'),GIT_TERMINAL_PROMPT:'0'};
    for(const k of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_OBJECT_DIRECTORY','GIT_COMMON_DIR','GIT_PROTOCOL']) delete env[k];
    function git(args,input) {
        const r=spawnSync('git',['--git-dir=.git','--work-tree=.',...args],{cwd:repo,env,input,windowsHide:true,timeout:12000,maxBuffer:2_000_000});
        if (r.error || r.status!==0) throw Error(r.error?.message || r.stderr.toString().slice(0,350));
        return r.stdout;
    }
    try {
        for (const name of ['manifest.json','index.js','style.css','shared.js','host.js','pair.js'])
            fs.copyFileSync(path.join(root,name),path.join(repo,name));
        git(['init','-q','-b','main','--template=']);
        git(['add','--','.']);
        git(['-c','user.name=TavernLink','-c','user.email=local@example.invalid','commit','-q','-m','Tavern Link 1.1.1']);
        const adv=Buffer.concat([Buffer.from('001e# service=git-upload-pack\n0000'),
            git(['upload-pack','--stateless-rpc','--advertise-refs','.'])]);
        return {adv,clean,hash:git(['rev-parse','HEAD']).toString().trim(),
            pack:input=>git(['upload-pack','--stateless-rpc','.'],input)};
    } catch(e) {clean(); throw e;}
}
async function body(req,limit) {
    const chunks=[]; let n=0;
    for await (const buf of req) {n+=buf.length; check(n<=limit,'请求太大');chunks.push(buf);}
    return Buffer.concat(chunks);
}
export async function serve(ip,port=8177,code=randomId(),log=console.log,gui=false) {
    check(privateIP(ip) || ip==='127.0.0.1','仅接受本机局域网 IPv4');
    let key=await importKey(code);
    const pair=pairing();
    let pairedId=null;
    let progress='',verified=false;
    const steps=new Map([
        ['scope','请在手机选择当前角色卡或一本世界书，再点分享。'],
        ['card','读取角色卡失败。请在手机刷新角色，或仅分享世界书。'],
        ['book','读取世界书失败。可先选择不分享世界书，单独测试角色卡。'],
        ['messages','聊天读取失败。请关闭聊天分享后重试。'],
        ['upload','上传未完成。请先缩小分享范围，再点重试。']
    ]);
    let attempt=null,parts=[],count=0;
    let inst;
    try {inst=installer();} catch(e) {log('安装源未启动，请检查 Git 是否安装。已装扩展仍可配对。'+e.message);}
    const issued=Date.now();
    let active=null,state={connected:false},snapshot=null,lastResult=null;
    const sessions=new Map();
    function record(fields={}) {
        state={...state,...fields,seen:Date.now()};
        save('state',state);
    }
    function share(s) {
        check(object(s) && idOK(s.base) && (object(s.card)||object(s.world?.entries)),'分享数据错误');
        save('snapshot',s);
        snapshot=s;
    }
    function processMessage(m) {
        check(idOK(m.sid) && idOK(m.nonce) && Number.isSafeInteger(m.seq) && m.seq>0,'消息格式错误');
        check(m.seq>(sessions.get(m.sid)||0),'消息已处理');
        if(m.type==='hello'){
            check(!sessions.has(m.sid),'请重新连接');
            verified=true;
            attempt=m.sid;parts=[];count=0;
            progress='加密连接已验证，等待手机读取所选内容。';
            sessions.set(m.sid,m.seq);
            return {version:2};
        }
        if(m.type==='issue' && attempt===m.sid && steps.has(m.stage)){
            parts=[];count=0;
            sessions.set(m.sid,m.seq);
            progress=steps.get(m.stage);
            return {};
        }
        if(m.type==='part' && attempt===m.sid){
            check(Number.isInteger(m.total) && m.total>0 && m.total<=438 &&
                m.i===parts.length && m.i<m.total && (!count || count===m.total) &&
                typeof m.text==='string' && m.text.length<=16000,'快照分段不完整，请重试');
            count=m.total;
            parts.push(m.text);
            sessions.set(m.sid,m.seq);
            progress='正在接收快照 '+parts.length+' / '+count;
            return {};
        }
        if(m.type==='finish'){
            check(attempt===m.sid && count>0 && parts.length===count,'快照尚未传完');
            const json=parts.join('');
            parts=[];count=0;
            check(Buffer.byteLength(json)<7000000,'快照过大');
            m={...m,type:'share',snap:JSON.parse(json)};
        }
        if (m.type==='share') {
            check(!sessions.has(m.sid) || attempt===m.sid,'请重新发起分享');
            share(m.snap);
            attempt=null;progress='';verified=true;parts=[];count=0;pair.clear();
            sessions.set(m.sid,m.seq);
            active=m.sid;
            record({connected:true,base:snapshot.base,waiting:null});
            log('已接收分享。现在可以让 Agent 运行 node agent.mjs inspect');
            return {};
        }
        check(active===m.sid,'分享已结束或已被替换');
        sessions.set(m.sid,m.seq);
        if (m.type==='bye') {
            active=null;verified=false;progress='手机已结束分享。';record({connected:false,waiting:null});return {};
        }
        if (m.type==='result') {
            if (lastResult===m.id && idOK(m.id)) return {};
            check(idOK(m.id) && state.waiting===m.id && ['applied','rejected','uncertain'].includes(m.status),'提案已过期');
            if (m.status==='applied') share(m.snap);
            const outcome={id:m.id,status:m.status,time:new Date().toISOString()};
            save('result-'+m.id,outcome);
            fs.rmSync(file(pending(state.base)),{force:true});
            record({base:snapshot.base,waiting:null,last:outcome});
            lastResult=m.id;
            log('手机回执 '+m.status);
            return {};
        }
        check(m.type==='poll' && m.base===snapshot.base,'快照已更换');
        if (m.observation && snapshot.world) {
            snapshot.activation=m.observation;
            save('snapshot',snapshot);
        }
        const name=pending(snapshot.base);
        if (exists(name)) {
            const p=read(name);
            check(idOK(p.id) && (!state.waiting || p.id===state.waiting),'提案编号不匹配');
            const changes=diffs(snapshot,p);
            if (!state.waiting) {
                save('backup-'+p.id,{base:snapshot.base,target:p.target,avatar:snapshot.card?.avatar,
                    book:snapshot.world?.name,changes},true);
                log('已备份原字段，等待手机确认。');
                record({waiting:p.id});
            }
            if (Date.now()-state.seen>4000) record();
            return {proposal:p};
        }
        if (Date.now()-state.seen>4000) record();
        return {};
    }
    const server=http.createServer(async(req,res)=>{
        function send(status,data='',mime='text/plain; charset=utf-8') {
            res.writeHead(status,{'Content-Type':mime,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
            res.end(data);
        }
        try {
            const peer=req.socket.remoteAddress;
            if (!peer || (!privateIP(peer) && peer!=='127.0.0.1')) return send(403);
            const route=req.method+' '+req.url;
            if (route==='GET /') return send(200,'Tavern Link 1.1.1 OK');
            if (gui && route==='POST /pair') {
                const m=JSON.parse((await body(req,1500)).toString());
                if(m.action==='status'){
                    const ready=!!pairedId && pairedId===m.id;
                    if(ready && !verified) progress='手机已确认数字，尚未收到快照。请检查手机上的分享内容与错误提示。';
                    return send(200,JSON.stringify({ready,pending:pair.view()?.id===m.id}));
                }
                if(active && Date.now()-state.seen<18000) return send(409);
                return send(200,JSON.stringify(await pair.handle(m,peer)));
            }
            if (inst && Date.now()-issued<15*60*1000) {
                if (route==='GET /TavernLink.git/info/refs?service=git-upload-pack')
                    return send(200,inst.adv,'application/x-git-upload-pack-advertisement');
                if (route==='POST /TavernLink.git/git-upload-pack')
                    return send(200,inst.pack(await body(req,128000)),'application/x-git-upload-pack-result');
            }
            if (route!=='POST /sync') return send(404);
            const usedKey=key;
            const m=await open(usedKey,(await body(req,9500000)).toString('ascii'),'phone');
            if(usedKey!==key || !server.listening) return send(403);
            if(m.type==='share') pair.clear();
            let result;
            try {result={ok:true,...processMessage(m)};}
            catch(e) {
                if(m.type==='share'||m.type==='finish')progress='电脑未保存快照，请查看手机上的错误提示。';
                result={ok:false,error:e.code?('电脑端保存失败 '+e.code):e.message};
            }
            send(200,await seal(key,{nonce:m.nonce,...result},'pc'));
        } catch {send(403);}
    });
    server.requestTimeout=35000;
    server.headersTimeout=10000;
    server.maxConnections=12;
    let cleaned=false;
    const cleanup=()=>{if(!cleaned){cleaned=true;inst?.clean();}};
    try {
        await new Promise((ok,fail)=>{server.once('error',fail);server.listen(port,ip,ok);});
        record(); process.once('exit',cleanup);
    } catch(e) {server.close();cleanup();throw e;}
    server.once('close',()=>{process.off('exit',cleanup);cleanup();record({connected:false});});
    const address=ip+':'+server.address().port;
    server.panel=()=>({
        address,install:!!inst && Date.now()-issued<900000,
        connected:!!active && Date.now()-state.seen<18000,request:pair.view(),
        paired:!!pairedId || verified,progress,verified,waiting:!!state.waiting,last:state.last?.status,
        card:snapshot?.card?.name,world:snapshot?.world?.name,entries:Object.keys(snapshot?.world?.entries||{}).length,
        hits:snapshot?.activation?.uids?.slice(0,25),seen:state.seen
    });
    server.confirm=(id,yes)=>{
        const k=pair.decide(id,yes);
        if(k){
            key=k;pairedId=id;active=null;snapshot=null;attempt=null;verified=false;progress='';
            sessions.clear();parts=[];count=0;
            record({connected:false,waiting:null,base:null,last:null});
        }
    };
    if(gui) return server;
    log('\nTavern Link  ·  等待安卓酒馆连接\n');
    if (inst) log('1  扩展安装地址（前 15 分钟有效）\n   http://'+address+'/TavernLink.git\n   本次安装提交 '+inst.hash+'\n');
    log('2  插件内填入电脑地址   '+address+'\n   本次配对码   '+code.match(/.{4}/g).join('-')+'\n');
    log('3  在手机点「连接并分享」，再让 Agent 打开\n   '+root+'\n\n本地数据保存在 '+dir+'\n只在可信 Wi-Fi 下使用。按 Ctrl+C 停止。');
    return server;
}
export function networks() {
    const list=Object.entries(os.networkInterfaces()).flatMap(([name,rows])=>rows
        .filter(r=>r.family==='IPv4' && privateIP(r.address) && !r.internal)
        .map(r=>({name,ip:r.address}))).sort((a,b)=>rank(a)-rank(b));
    function rank(x) {return /wlan|wi-fi|无线/i.test(x.name)?0:/^(以太网|Ethernet)/i.test(x.name)?1:2;}
    return list;
}
async function main() {
    const list=networks();
    let ip=process.argv[2];
    if (!ip) {
        check(list.length,'未发现局域网 IPv4，请连接 Wi-Fi 后重试');
        list.forEach((r,i)=>console.log('  '+(i+1)+'  '+r.name+'  '+r.ip));
        const rl=createInterface({input:process.stdin,output:process.stdout});
        const n=(await rl.question('选择和手机同一网络的编号（回车选 1） > ')).trim() || '1';
        rl.close(); ip=list[Number(n)-1]?.ip;
        check(ip,'无效编号');
    }
    const server=await serve(ip,Number(process.argv[3]||8177));
    process.once('SIGINT',()=>{server.close();server.closeAllConnections();});
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url)
    main().catch(e=>{console.error('启动失败',e.message);process.exitCode=1;});

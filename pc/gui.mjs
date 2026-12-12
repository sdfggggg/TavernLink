import http from 'node:http';
import fs from 'node:fs';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {serve,networks} from './server.mjs';
import {check,randomId} from '../shared.js';
import qrcode from './qrcode.mjs';

const pages=new Map([['/','panel.html'],['/panel.css','panel.css'],['/panel.js','panel.js']]);
const mime={'html':'text/html','css':'text/css','js':'text/javascript'};
export function qrImage(text){
    const qr=qrcode(0,'M');
    qr.addData(text);qr.make();
    return 'data:image/svg+xml;base64,'+Buffer.from(qr.createSvgTag(6,24)).toString('base64');
}
export async function panel(port=18177,options={}){
    let lan=null,code=null,ip=null,busy=false,last=Date.now(),qr=null,legacy=null;
    const list=options.networks||networks();
    async function stop(){
        const old=lan;
        lan=code=ip=qr=legacy=null;
        if(old) await new Promise(ok=>{old.close(ok);old.closeAllConnections();});
    }
    async function start(address){
        check(list.some(x=>x.ip===address),'请选择本机网卡');
        await stop();
        const k=randomId();
        lan=await serve(address,options.lanPort??8177,k,()=>{},true);
        code=k;ip=address;
        qr=qrImage('TL1|'+lan.panel().address+'|'+code);legacy=qrImage(code);
    }
    let origin;
    const server=http.createServer(async(req,res)=>{
        const send=(status,data,type='application/json')=>{
            res.writeHead(status,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store',
                'Content-Security-Policy':"default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
                'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});
            res.end(type==='application/json'?JSON.stringify(data):data);
        };
        if('http://'+req.headers.host!==origin || (req.headers.origin && req.headers.origin!==origin))return send(403,{});
        if(req.method==='GET' && pages.has(req.url)){
            const f=pages.get(req.url);
            return send(200,fs.readFileSync(new URL('./'+f,import.meta.url)),mime[f.split('.')[1]]);
        }
        if(req.method!=='POST'||req.url!=='/control'||req.headers.origin!==origin||req.headers['x-tavern']!=='panel')return send(403,{});
        let acquired=false;
        try{
            let raw='';for await(const part of req){raw+=part;check(raw.length<1500,'请求过长');}
            const m=JSON.parse(raw);last=Date.now();
            if(m.action!=='state'){
                check(!busy,'操作处理中');busy=acquired=true;
                switch(m.action){
                    case 'start':await start(m.ip);break;
                    case 'stop':await stop();break;
                    case 'decide':check(lan,'请先启动服务');lan.confirm(m.id,m.yes===true);break;
                    case 'exit':await stop();send(200,{closed:true});server.close();return;
                    default:throw Error('未知操作');
                }
            }
            const view=lan?.panel();
            const show=view && !view.paired && !view.request && !view.connected;
            send(200,{list,ip,view,qr:show?qr:null,legacy:show?legacy:null,code:show?code:null});
        }catch(e){send(400,{error:e.code==='EADDRINUSE'?'端口 8177 已占用，请先关掉旧版服务。':e.message});}
        finally{if(acquired)busy=false;}
    });
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
    origin='http://127.0.0.1:'+server.address().port;
    const heartbeat=setInterval(()=>{if(Date.now()-last>180000 && !busy){server.close();server.closeAllConnections();}},15000);
    server.once('close',()=>{clearInterval(heartbeat);stop();});
    return {server,origin};
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
    let url='http://127.0.0.1:18177';
    try{url=(await panel()).origin;}
    catch(e){if(e.code!=='EADDRINUSE')throw e;}
    console.log('Tavern Link  '+url);
    if(process.platform==='win32'){
        const edge=['PROGRAMFILES(X86)','PROGRAMFILES','LOCALAPPDATA'].map(n=>process.env[n]+'/Microsoft/Edge/Application/msedge.exe').find(p=>fs.existsSync(p));
        const p=edge?spawn(edge,['--app='+url,'--window-size=1010,800'],{detached:true,stdio:'ignore'}):
          spawn('rundll32.exe',['url.dll,FileProtocolHandler',url],{detached:true,stdio:'ignore'});
        p.unref();
    }
}

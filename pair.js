// Compare a short authentication string on the two screens. Only public keys
// cross the network. Commit the phone key before receiving the desktop key.
import {check,hex,randomId,importKey} from './shared.js';
const enc=new TextEncoder();
const hash=async bytes=>new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
const curve={name:'ECDH',namedCurve:'P-256'};
export async function ephemeral() {
    check(globalThis.crypto?.subtle,'请更新 WebView，当前环境缺少 Web Crypto');
    const keys=await crypto.subtle.generateKey(curve,false,['deriveBits']);
    const pub=hex(new Uint8Array(await crypto.subtle.exportKey('raw',keys.publicKey)));
    return {priv:keys.privateKey,pub};
}
export async function commit(pub) {return hex(await hash(enc.encode('TL2/phone/'+pub)));}
export async function compare(local,remote,id,isPhone) {
    check(/^04[0-9a-f]{128}$/.test(remote),'配对数据无效');
    const pub=await crypto.subtle.importKey('raw',Uint8Array.from(remote.match(/../g),h=>parseInt(h,16)),curve,false,[]);
    const shared=await crypto.subtle.deriveBits({name:'ECDH',public:pub},local.priv,256);
    const transcript=enc.encode('TL2/'+id+'/'+(isPhone?local.pub+remote:remote+local.pub));
    const secret=await crypto.subtle.importKey('raw',shared,'HKDF',false,['deriveBits']);
    const out=await crypto.subtle.deriveBits({name:'HKDF',hash:'SHA-256',salt:await hash(transcript),info:enc.encode('TavernLink/pair/v2')},secret,256);
    const digits=String(new DataView(out).getUint32(16)%1000000).padStart(6,'0');
    return {digits,key:await importKey(hex(new Uint8Array(out,0,16)))};
}
export function pairing() {
    let pending=null, attempts=[];
    function current(){
        if (pending && pending.until<Date.now()) pending=null;
        return pending;
    }
    return {
        view() {
            const p=current();
            return p?.digits?{id:p.id,digits:p.digits,peer:p.peer,until:p.until}:null;
        },
        decide(id,yes) {
            const p=current();
            check(p?.id===id && p.digits,'请求已失效');
            pending=null;
            return yes?p.key:null;
        },
        clear(){pending=null;},
        async handle(m,peer) {
            const p=current();
            if(m.action==='begin'){
                attempts=attempts.filter(t=>Date.now()-t<60000);
                check(!p && attempts.length<8 && /^[a-f0-9]{64}$/.test(m.commit),'电脑正忙，请稍后再试');
                attempts.push(Date.now());
                const next=pending={peer,id:randomId(),commit:m.commit,until:Date.now()+15000};
                next.local=await ephemeral();
                return {id:next.id,pub:next.local.pub};
            }
            check(p && p.id===m.id && p.peer===peer,'请求已过期，请重试');
            if(m.action==='cancel'){pending=null;return {};}
            check(m.action==='reveal' && !p.used && typeof m.pub==='string','配对步骤无效');
            p.used=true;
            check(await commit(m.pub)===p.commit,'配对校验失败');
            const result=await compare(p.local,m.pub,p.id,false);
            Object.assign(p,result,{until:Date.now()+90000});
            return {ok:true};
        }
    };
}

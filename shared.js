// Shared by the WebView and the PC. No dynamic evaluation, paths or command dispatch.
export function check(condition, message) { if (!condition) throw Error(message); }
export function object(x) { return x !== null && typeof x === 'object' && !Array.isArray(x); }
export const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
export const copy = x => JSON.parse(JSON.stringify(x));
export const cardKeys = ['description','personality','scenario','first_mes','mes_example','system_prompt','post_history_instructions'];
const plain = v => typeof v === 'string' && v.length <= 200000 && !v.includes('\0');
const keys = v => Array.isArray(v) && v.length <= 300 && v.every(x => plain(x) && x.trim() && x.length <= 512);
const bool = v => typeof v === 'boolean';
const integer = (a,b) => v => Number.isInteger(v) && v >= a && v <= b;
const optional = fn => v => v === null || fn(v);
const rules = {
    comment:plain, content:plain, key:keys, keysecondary:keys, constant:bool, disable:bool,
    selective:bool, selectiveLogic:integer(0,3), order:integer(0,100000),
    probability:integer(0,100), useProbability:bool, caseSensitive:optional(bool),
    matchWholeWords:optional(bool), scanDepth:optional(integer(0,100)),
    preventRecursion:bool, excludeRecursion:bool
};
export const worldKeys = Object.keys(rules);
export const uidOK = k => /^(0|[1-9]\d{0,14})$/.test(k);
export const idOK = k => typeof k === 'string' && /^[a-f0-9]{32}$/.test(k);
export const hex = arr => Array.from(arr,x => x.toString(16).padStart(2,'0')).join('');
export const randomId = () => hex(crypto.getRandomValues(new Uint8Array(16)));

export function diffs(s,p) {
    check(object(p) && p.base === s.base && idOK(s.base),'快照已变化，请重新读取');
    check(plain(p.reason) && p.reason.trim() && p.reason.length <= 600,'请给出 1 至 600 字的修改理由');
    check(object(p.changes) && ['card','world'].includes(p.target),'目标或 changes 格式错误');
    const list = [];
    function add(item,fields,uid) {
        check(object(item) && object(fields),'条目不存在或字段格式错误');
        for (const [key,value] of Object.entries(fields)) {
            const rule = uid == null ? (cardKeys.includes(key) && plain) : (worldKeys.includes(key) && rules[key]);
            check(rule && rule(value),'不支持的字段或值类型 ' + key);
            check(rule(item[key]),'原字段缺失或类型不支持，请在酒馆内编辑 ' + key);
            if (!same(item[key],value)) list.push({uid,key,before:item[key],after:value});
        }
    }
    if (p.target === 'card') add(s.card,p.changes,null);
    else for (const [uid,fields] of Object.entries(p.changes)) {
        check(uidOK(uid) && s.world?.entries?.[uid],'未分享该 UID ' + uid);
        add(s.world.entries[uid],fields,uid);
    }
    check(list.length > 0 && list.length <= 30,'每次需有 1 至 30 处实际改动');
    check(new TextEncoder().encode(JSON.stringify(p)).length <= 800000,'提案太大，请分批');
    return list;
}
export function privateIP(ip) {
    const parts = ip.split('.');
    if (parts.length !== 4 || parts.some(x => !/^(0|[1-9]\d{0,2})$/.test(x) || +x > 255)) return false;
    const [a,b] = parts.map(Number);
    return a===10 || (a===192 && b===168) || (a===172 && b>=16 && b<=31);
}
const utf8 = new TextEncoder();
export async function importKey(code) {
    const str = code.toLowerCase().replace(/[\s-]/g,'');
    check(idOK(str),'请填写电脑窗口中的 32 位配对码');
    check(globalThis.crypto?.subtle,'当前 WebView 没有 Web Crypto，请更新系统 WebView 与酒馆');
    return crypto.subtle.importKey('raw',Uint8Array.from(str.match(/../g),x=>parseInt(x,16)),'AES-GCM',false,['encrypt','decrypt']);
}
function encode(arr) {
    let s = '';
    for (let i=0;i<arr.length;i+=16384) s+=String.fromCharCode(...arr.subarray(i,i+16384));
    return btoa(s);
}
function params(iv,dir) { return {name:'AES-GCM',iv,additionalData:utf8.encode('TavernLink/1/'+dir)}; }
export async function seal(key,msg,dir) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = utf8.encode(JSON.stringify(msg));
    check(data.byteLength < 7000000,'快照超过 7 MB，请缩小分享范围');
    const buf = await crypto.subtle.encrypt(params(iv,dir),key,data);
    return encode(iv)+encode(new Uint8Array(buf));
}
export async function open(key,str,dir) {
    check(typeof str === 'string' && str.length < 9500000,'数据过大');
    const bytes = Uint8Array.from(atob(str),x => x.charCodeAt(0));
    const raw = await crypto.subtle.decrypt(params(bytes.subarray(0,12),dir),key,bytes.subarray(12));
    return JSON.parse(new TextDecoder().decode(raw));
}

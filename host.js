import {check,object,copy,same,cardKeys,worldKeys,uidOK,diffs,randomId} from './shared.js';

const ctx = () => window.SillyTavern.getContext();
const pick = (obj,fields) => Object.fromEntries(fields.filter(k=>obj?.[k]!==undefined).map(k=>[k,obj[k]]));
const form = {
    description:'description_textarea', personality:'personality_textarea', scenario:'scenario_pole',
    first_mes:'firstmessage_textarea', mes_example:'mes_example_textarea',
    system_prompt:'system_prompt_textarea',post_history_instructions:'post_history_instructions_textarea'
};
const mirror = cardKeys.slice(0,5);
const extra = ['uid','position','depth','role','group','groupWeight','vectorized','sticky','cooldown','delay',
    'delayUntilRecursion','triggers','ignoreBudget','outletName','matchPersonaDescription',
    'matchCharacterDescription','matchCharacterPersonality','matchScenario','matchCreatorNotes','matchCharacterDepthPrompt'];
export function current() {
    const c = ctx();
    const card = c.groupId == null ? c.characters?.[c.characterId] : null;
    return {avatar:card?.avatar || '',name:card?.name || '',chat:c.chatId || '',
        bound:card?.data?.extensions?.world || '',books:c.getWorldInfoNames?.() || []};
}
function guard(scope) {
    const c = current();
    check(c.avatar===scope.avatar && c.chat===scope.chat,'已切换角色或聊天，请重新连接');
    check(!scope.book || !c.books.length || c.books.includes(scope.book),'世界书已更名或移除');
}
async function post(path,body) {
    const res = await fetch('/api/'+path,{method:'POST',headers:ctx().getRequestHeaders(),body:JSON.stringify(body)});
    check(res.ok,'酒馆读写失败 '+path+' HTTP '+res.status);
    return res;
}
async function readCard(avatar) {
    const raw = await (await post('characters/get',{avatar_url:avatar})).json();
    check(raw.avatar===avatar && object(raw.data),'角色卡数据异常，请重新打开角色');
    const card = {avatar,name:raw.name,world:raw.data.extensions?.world || ''};
    for (const k of cardKeys) card[k] = raw.data[k] ?? raw[k] ?? '';
    card.alternate_greetings = raw.data.alternate_greetings || [];
    card.depth_prompt = raw.data.extensions?.depth_prompt?.prompt || '';
    return card;
}
async function diskBook(name) {
    const d = await (await post('worldinfo/get',{name})).json();
    check(object(d?.entries),'世界书读取失败');
    return d;
}
function cleanBook(name,d) {
    const entries = {};
    const rows=Object.entries(d.entries);
    const counts=new Map();
    for(const [id,e] of rows){
        const uid=String(e?.uid ?? id);
        counts.set(uid,(counts.get(uid)||0)+1);
    }
    let readOnly=0;
    for (const [id,e] of rows) {
        const uid=String(e?.uid ?? id);
        if(uidOK(id) && object(e) && uid===id && counts.get(uid)===1){
            entries[id] = pick(e,[...worldKeys,...extra]);
        }else{
            const ref='readonly-'+(++readOnly);
            entries[ref]={...pick(object(e)?e:{},[...worldKeys,...extra]),readOnly:true,sourceKey:id,
                triggerUid:object(e) && counts.get(uid)===1 && (typeof e.uid==='string'||Number.isSafeInteger(e.uid))?uid:null};
        }
    }
    return readOnly?{name,entries,readOnly}:{name,entries};
}
function activation(batch,name,state) {
    const entries=batch?.entries ?? batch?.activated?.entries;
    if (!Array.isArray(entries)) return {state:'unsupported'};
    return {state,timestampMs:batch.timestampMs ?? batch.timestamp,trigger:batch.trigger,
        uids:entries.filter(e=>e.world===name).map(e=>String(e.uid))};
}
export async function observe(scope,notify) {
    const api=window.__TAURITAVERN__?.api?.worldInfo;
    check(typeof api?.subscribeActivations==='function','当前版本无实时接口');
    return api.subscribeActivations(batch=>{
        const c=current();
        if (c.avatar!==scope.avatar || c.chat!==scope.chat) return;
        notify(activation(batch,scope.book,'live'));
    });
}
async function lastActivation(name) {
    const api = window.__TAURITAVERN__?.api?.worldInfo;
    try {
        const batch = await api?.getLastActivation?.();
        if (!batch) return {state:api?.getLastActivation?'none':'unavailable'};
        return activation(batch,name,'last_global');
    } catch { return {state:'unavailable'}; }
}
export async function collect(scope,stage=()=>{}) {
    stage('scope');
    guard(scope);
    check(scope.book || (scope.card && scope.avatar),'请选择角色卡或世界书');
    const snap = {base:randomId(),captured:new Date().toISOString()};
    if (scope.card) {stage('card');snap.card = await readCard(scope.avatar);}
    if (scope.book) {
        stage('book');
        snap.world = cleanBook(scope.book,await diskBook(scope.book));
        snap.activation = await lastActivation(scope.book);
    }
    stage('scope');guard(scope);
    if (scope.count) stage('messages');
    if (scope.count) snap.messages = ctx().chat.filter(x=>x && !x.is_system && typeof x.mes==='string')
        .slice(-scope.count).map(x=>({role:x.is_user?'user':'character',text:x.mes}));
    return copy(snap);
}
function bookChange(d,{uid,key,after}) {
    const e = d.entries[uid];
    check(!(key==='constant' && after && e.vectorized),'向量条目转常驻请使用世界书编辑器');
    e[key] = after;
    const orig = d.originalData?.entries;
    if (!Array.isArray(orig)) return;
    const raw = orig.find(x=>String(x.uid ?? x.id)===uid);
    if (!raw) return;
    const mapping = {comment:'comment',content:'content',key:'keys',keysecondary:'secondary_keys',
        order:'insertion_order',constant:'constant',selective:'selective',disable:'enabled'};
    if (mapping[key]) raw[mapping[key]] = key==='disable' ? !after : after;
    else {
        if (!raw.extensions) raw.extensions = {};
        const extKey=['selectiveLogic','useProbability'].includes(key)?key:key.replace(/[A-Z]/g,m=>'_'+m.toLowerCase());
        raw.extensions[extKey] = after;
    }
}
function verifyForm(s,changes,refresh) {
    const byID = k => document.getElementById(k);
    if (byID('avatar_url_pole')?.value !== s.avatar) return;
    for (const change of changes) {
        const node = byID(form[change.key]);
        if (!node) continue;
        const norm = x => x.replace(/\r\n?/g,'\n');
        if (!refresh) check(norm(node.value)===norm(change.before),'编辑器有未同步的内容，请先保存并重新分享');
        else if (norm(node.value)===norm(change.before)) node.value = change.after;
    }
    if (refresh && byID('character_json_data')) {
        const c = ctx();
        const card = c.characters[c.characterId];
        if (card?.avatar===s.avatar && card.json_data) byID('character_json_data').value = card.json_data;
    }
}
function sorted(x) {
    if (Array.isArray(x)) return x.map(sorted);
    if (object(x)) return Object.fromEntries(Object.keys(x).sort().map(k=>[k,sorted(x[k])]));
    return x;
}
export async function apply(scope,snap,proposal,stillActive) {
    const list = diffs(snap,proposal);
    function ready() {
        guard(scope);
        check(stillActive(),'已断开或连接已过期');
        check(!ctx().streamingProcessor && !document.querySelector('#mes_stop:not([style*="display: none"])')?.getClientRects().length,
            '请等待生成结束');
    }
    ready();
    const stale = '内容已变化或有未保存编辑，请重新分享后再试';
    const mismatch = '写入后读回不一致，请在酒馆内检查，勿重复提交';
    if (proposal.target==='card') {
        const avatar = scope.avatar;
        const before = await readCard(avatar);
        check(same(snap.card,before),stale);
        const data = Object.fromEntries(list.map(x=>[x.key,x.after]));
        const patch = {avatar,data,...pick(data,mirror)};
        verifyForm(before,list,false);
        ready();
        await post('characters/merge-attributes',patch);
        const after = await readCard(avatar);
        await ctx().getOneCharacter?.(avatar);
        check(same(after,{...before,...data}),mismatch);
        verifyForm(before,list,true);
        return after;
    }
    const name = scope.book;
    const c = ctx();
    check(c.loadWorldInfo && c.saveWorldInfo,'酒馆缺少世界书读写接口');
    const cached = await c.loadWorldInfo(name);
    const disk = await diskBook(name);
    check(same(sorted(cached),sorted(disk)) && same(sorted(snap.world),sorted(cleanBook(name,disk))),stale);
    const edited = copy(disk);
    for (const change of list) bookChange(edited,change);
    ready();
    await c.saveWorldInfo(name,edited,true);
    const actual = await diskBook(name);
    check(same(sorted(edited),sorted(actual)),mismatch);
    c.reloadWorldInfoEditor?.(name);
    return cleanBook(name,actual);
}

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {check,randomId,idOK} from '../shared.js';
export const root = fileURLToPath(new URL('../',import.meta.url));
export const dir = process.env.TAVERN_LINK_DATA || path.join(root,'data');
export const file = name=>path.join(dir,name+'.json');
export const exists = name=>fs.existsSync(file(name));
export const read = name=>JSON.parse(fs.readFileSync(file(name),'utf8').replace(/^\uFEFF/,''));
export function save(name,obj,once=false) {
    fs.mkdirSync(dir,{recursive:true});
    const tmp=file('.tmp-'+randomId());
    fs.writeFileSync(tmp,JSON.stringify(obj,null,2),{mode:0o600});
    const lock=file(name)+'.lock';
    let held=false;
    try {
        if (once) {
            fs.closeSync(fs.openSync(lock,'wx'));
            held=true;
            check(!exists(name),'该提案或备份已存在');
        }
        fs.renameSync(tmp,file(name));
    } finally {
        if (held) fs.rmSync(lock,{force:true});
        fs.rmSync(tmp,{force:true});
    }
}
export function pending(base) {
    check(idOK(base),'快照编号无效');
    return 'proposal-'+base;
}

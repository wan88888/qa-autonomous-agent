import { DatabaseSync } from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {resolve} from 'node:path';

export type VerifiedProfile={open_id:string;tenant_key:string;name?:string;avatar_thumb?:unknown;avatar_url?:unknown;avatar_middle?:unknown;avatar_big?:unknown};
export type LoginUser={id:string;name:string;avatar:string};
export class LoginError extends Error { constructor(message:string,readonly status=403){super(message);} }
function avatar(p:VerifiedProfile){
  for(const value of [p.avatar_thumb,p.avatar_url,p.avatar_middle,p.avatar_big]){
    if(typeof value!=='string'||value.length>2048)continue;
    try{const u=new URL(value);if(u.protocol==='https:'&&!u.username&&!u.password)return u.href;}catch{/* skip malformed avatar */}
  }
  return '';
}
export function identityStore(file?:string){
  let conn:DatabaseSync|undefined;
  function db(){
    if(conn)return conn;
    const dir=resolve(process.env.QA_DATA_DIR||'.data');
    if(!file)mkdirSync(dir,{recursive:true,mode:0o700});
    conn=new DatabaseSync(file||resolve(dir,'qa.sqlite'));conn.exec(`CREATE TABLE IF NOT EXISTS feishu_identities(
      id TEXT PRIMARY KEY, app_id TEXT NOT NULL, open_id TEXT NOT NULL, tenant_key TEXT NOT NULL,
      name TEXT NOT NULL, avatar TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
      UNIQUE(app_id,open_id))`);return conn;
  }
  function find(id:string):LoginUser|null{
    const row=db().prepare('SELECT id,name,avatar FROM feishu_identities WHERE id=? AND active=1').get(id);
    return row?{id:String(row.id),name:String(row.name),avatar:String(row.avatar)}:null;
  }
  function resolveIdentity(appId:string,p:VerifiedProfile,allowCreate:boolean){
    const d=db(),name=p.name?.trim().slice(0,150)||'飞书用户',photo=avatar(p);
    if(allowCreate)d.prepare('INSERT INTO feishu_identities(id,app_id,open_id,tenant_key,name,avatar) VALUES(?,?,?,?,?,?) ON CONFLICT(app_id,open_id) DO NOTHING').run(randomUUID(),appId,p.open_id,p.tenant_key,name,photo);
    const row=d.prepare('SELECT id,tenant_key,active FROM feishu_identities WHERE app_id=? AND open_id=?').get(appId,p.open_id);
    if(!row)throw new LoginError('此飞书账号尚未关联工作台账号，请联系管理员。');
    if(!row.active||row.tenant_key!==p.tenant_key)throw new LoginError('工作台账号已停用或所属企业不匹配。');
    d.prepare('UPDATE feishu_identities SET name=?,avatar=? WHERE id=?').run(name,photo,row.id);
    return {id:String(row.id),name,avatar:photo};
  }
  return {find,resolveIdentity,close:()=>conn?.close()};
}

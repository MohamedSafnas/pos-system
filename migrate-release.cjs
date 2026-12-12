// Run from a protected workstation, never from Render build/start scripts.
const {Pool}=require('pg');const fs=require('node:fs');const path=require('node:path');
const {releaseConfig}=require('./release-config.cjs');const {preflight,tables}=require('./release-preflight.cjs');const {hashPassword,HASH}=require('./auth.cjs');
require('dotenv').config({quiet:true});
const names=['01-size-color-migration.sql','02-existing-returns-schema-compatibility.sql','05-product-photo-gallery.sql','06-photo-quality.sql'];
async function main(){
 const apply=process.argv[2]==='--apply';if(process.argv.length!==3||(!apply&&process.argv[2]!=='--preflight'))throw Error('Use --preflight or --apply');
 const config=releaseConfig(process.env,!apply);if(config.local)throw Error('Release migration refuses the local test target');
 if(apply&&process.env.POS_MIGRATION_CONFIRM!==`BACKUP-VERIFIED-WRITERS-STOPPED:${process.env.POS_EXPECTED_PROJECT_REF}`)throw Error('Explicit cutover confirmation required');
 const db=new Pool(config.pool);let c;try{c=await db.connect();await c.query(apply?'BEGIN':'BEGIN READ ONLY');
 if(apply){await c.query("SET LOCAL lock_timeout='10s'");await c.query('LOCK TABLE '+tables.map(t=>'public.'+t).join(',')+' IN ACCESS EXCLUSIVE MODE');}
 const {ok,report}=await preflight(c);console.log(JSON.stringify(report,null,2));if(!ok)throw Error('Preflight failed');
 if(!apply){await c.query('ROLLBACK');console.log('PASS: read-only preflight; no changes');return;}
 const users=await c.query('SELECT id,password,role FROM public.users');if(users.rows.some(u=>typeof u.password!=='string'||!u.password||HASH.test(u.password)||Buffer.byteLength(u.password,'utf8')>1024))throw Error('Unexpected password state');
 for(const name of names){const sql=fs.readFileSync(path.join(__dirname,'release-sql',name),'utf8').replace(/^BEGIN;\s*$/m,'').replace(/^COMMIT;\s*$/m,'');await c.query(sql);}
 await c.query('ALTER TABLE public.users ALTER COLUMN password TYPE text');for(const u of users.rows)await c.query('UPDATE public.users SET password=$1 WHERE id=$2',[await hashPassword(u.password),u.id]);
 await c.query(`CREATE TABLE public.pos_sessions(token_hash text PRIMARY KEY CHECK (token_hash ~ '^[a-f0-9]{64}$'),user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,expires_at timestamptz NOT NULL,approved_bill_id bigint,approval_reason text,approval_expires_at timestamptz);CREATE INDEX pos_sessions_user_idx ON public.pos_sessions(user_id);CREATE INDEX pos_sessions_expiry_idx ON public.pos_sessions(expires_at);ALTER TABLE public.pos_sessions ENABLE ROW LEVEL SECURITY;ALTER TABLE public.audit_logs ADD COLUMN actor_user_id bigint;CREATE TABLE public.pos_release_migrations(version text PRIMARY KEY,applied_at timestamptz NOT NULL DEFAULT now());ALTER TABLE public.pos_release_migrations ENABLE ROW LEVEL SECURITY;`);
 for(const t of [...tables,'product_images','pos_sessions','pos_release_migrations']){await c.query(`ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY`);await c.query(`REVOKE ALL ON TABLE public.${t} FROM PUBLIC, anon, authenticated`);}
 await c.query('INSERT INTO public.pos_release_migrations(version) VALUES($1)',['advanced-security-v1']);
 for(const t of tables){const r=await c.query(`SELECT count(*)::int AS n FROM public.${t}`);if(r.rows[0].n!==report.counts[t])throw Error('Unexpected record count change');}
 await c.query('COMMIT');console.log('PASS: release migration committed; account and table counts preserved');
 }catch(e){if(c)await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c?.release();await db.end();}
}
main().catch(e=>{console.error('Release operation blocked or failed; SQLSTATE:',/^[0-9A-Z]{5}$/.test(e.code||'')?e.code:'not available');process.exitCode=1;});

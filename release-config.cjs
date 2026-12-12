// Fail closed. Local mode remains the default permitted test environment.
function releaseConfig(env=process.env,readOnly=false){
 const local=env.LOCAL_TEST_MODE==='true';
 let target;try{target=new URL(env.DATABASE_URL||'');}catch{throw Error('Invalid database URI');}
 if(!['postgres:','postgresql:'].includes(target.protocol)||target.search||target.hash)throw Error('Use a PostgreSQL URI without query or fragment');
 if(local){
  if(target.hostname!=='127.0.0.1'||target.port!=='55432'||target.pathname!=='/pos_recovery_test')throw Error('Unsafe local test database target');
  if(env.POS_RELEASE_MODE)throw Error('Conflicting local and release modes');
  return {local:true,pool:{connectionString:env.DATABASE_URL,ssl:false},origins:['http://localhost:8082','http://127.0.0.1:8082']};
 }
 if(env.POS_RELEASE_MODE!=='production'||(!readOnly&&env.POS_RELEASE_APPROVAL!=='verified-cutover'))throw Error('Production release not enabled');
 const ref=env.POS_EXPECTED_PROJECT_REF||'';
 if(!/^[a-z0-9]{20}$/.test(ref)||!/^aws-[0-9]+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(target.hostname)||target.port!=='5432'||target.pathname!=='/postgres'||decodeURIComponent(target.username)!=='postgres.'+ref)throw Error('Unexpected Supabase session pooler target');
 const ca=(env.POS_DB_CA_PEM||'').replace(/\\n/g,'\n');
 if(!ca.includes('-----BEGIN CERTIFICATE-----'))throw Error('Supabase database CA certificate required');
 if(readOnly)return {local:false,pool:{connectionString:env.DATABASE_URL,ssl:{ca,rejectUnauthorized:true}},origins:[]};
 const origins=(env.POS_WEB_ORIGINS||'').split(',').map(x=>x.trim()).filter(Boolean);
 for(const origin of origins){const u=new URL(origin);if((u.protocol!=='https:'&&!/^http:\/\/(localhost|127\.0\.0\.1):(8081|8082)$/.test(origin))||u.origin!==origin)throw Error('Approved web origins must be HTTPS origins');}
 if(!/^\d{6,12}$/.test(env.ADMIN_OVERRIDE_PIN||''))throw Error('Administrator PIN required');
 if(env.PHOTO_SUPABASE_URL!==`https://${ref}.supabase.co`||!/^sb_secret_/.test(env.PHOTO_SUPABASE_SECRET_KEY||'')||env.PHOTO_SUPABASE_BUCKET!=='pos-product-photos'||env.PHOTO_STORAGE_MODE)throw Error('Private photo storage config required for the expected project');
 return {local:false,pool:{connectionString:env.DATABASE_URL,ssl:{ca,rejectUnauthorized:true}},origins};
}
module.exports={releaseConfig};

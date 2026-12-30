// PGLITE_MODULE can point to an installed PGlite distribution for this disposable PostgreSQL test.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
const { PGlite } = await import(process.env.PGLITE_MODULE ? pathToFileURL(process.env.PGLITE_MODULE).href : "@electric-sql/pglite");
const db = new PGlite();
const read = file => readFile(new URL(file, import.meta.url), "utf8");
const id = n => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
const [user, writer, owner] = [1, 2, 99].map(id);
const [agent, writerAgent, item, carrier, policy] = [10,20,30,40,50].map(id);
const query = (sql,params=[]) => db.query(sql,params);
const scan = () => query("select galaxy_operations.refresh_lead_review()");
const report = async () => (await query("select public.owner_lead_review() as report")).rows[0].report.rows.find(row=>row.user_id===user);
const login = uid => query("select set_config('test.uid',$1,false)",[uid]);
try {
  await db.exec(await read("./tests/verified-contract-fixture.sql"));
  await db.exec(await read("./tests/lead-review-fixture.sql"));
  for (const name of ["20261211041000_cross_channel_lead_review","20261211041100_lead_review_desk","20261211041200_log_contact_before_file",
    "20261211041100_lead_review_desk","20261211041200_log_contact_before_file"]) {
    await db.exec(await read("../supabase/migrations/"+name+".sql"));
  }
  await login(user);
  await assert.rejects(report,/insufficient_privilege|permission denied/i);
  await assert.rejects(query("select public.owner_set_lead_review($1,true,'review')",[user]),/insufficient_privilege|permission denied/i);
  await login(owner);
  await db.exec(`
    insert into agents(id,user_id,status,created_at) values ('${agent}','${user}','active',now()-interval '20 days'),('${writerAgent}','${writer}','active',now()-interval '60 days');
    insert into carriers values('${carrier}','Ethos');
    insert into lead_bundle_items values('${item}','Sample','Person');
    insert into dialer_agent_logins(user_id,dialer_user,active) values('${user}','seat',true),('${writer}','other',true);
    insert into galaxy_operations.dialer_access(rm_user_id,allowed,is_system) values('personal',true,false);
    insert into galaxy_operations.readymode_personal_logins values('personal','${agent}');
    insert into lead_phone_reveals select '${user}',(5550000000+n)::text,'${item}',now()-interval '6 days' from generate_series(1,200) n;
    insert into dialer_call_log(dialer_user,phone,first_name,last_name,created_at,talk_seconds,status)
      select 'seat',(5550000000+n)::text,'Sample','Person',now()-interval '5 days',5,'N' from generate_series(1,200) n;
    insert into readymode_dialer_calls select md5(n::text)::uuid,'${agent}',(5550000000+n)::text,'Sample','Person',now()-interval '5 days'+n*interval '1 minute',120,'{}' from generate_series(1,6) n;
    insert into readymode_call_transcripts(id,call_id,word_count,raw_text,segments) select gen_random_uuid(),id,100,null,
      jsonb_build_array(jsonb_build_object('text',case when lead_phone10='5550000001' then 'Your application has been submitted.' else 'Good morning.' end)) from readymode_dialer_calls;
    insert into readymode_call_analysis(call_id,transcript_id,script_score,off_script,stage_reached,analyzed_at)
      select t.call_id,t.id,case when c.lead_phone10<='5550000003' then 20 else 90 end,false,'presentation',now()
      from readymode_call_transcripts t join readymode_dialer_calls c on c.id=t.call_id where c.lead_phone10<='5550000005';
    insert into ethos_book_policies values('POL','5550000001');
    insert into carrier_book_policies(agent_id,carrier,policy_number,policy_key,client_name,sold_on,status_bucket)
      values('${writerAgent}','Ethos','POL','POL','Sample Person',current_date-4,'issued');
    insert into fixture_inventory values('${user}',25,30);
  `);
  await scan();
  assert.deepEqual((await query("select public.owner_lead_review()->'coverage' as counts")).rows[0].counts,{ calls:6, attributed:6, transcripts:6 });
  let row = await report();
  assert.equal(row.leads,200); assert.equal(row.hand,200); assert.equal(row.dialer,200);
  assert.equal(row.volume_flag,true); assert.equal(row.script_flag,true); assert.equal(row.effort_flag,true);
  assert.equal(row.limited,false); assert.equal(row.roi_pct,null);
  const reasons = row.cases.map(c=>c.reason);
  assert.equal(reasons.filter(r=>r==='new_agent_sample').length,3);
  assert.ok(reasons.includes('carrier_without_post')); assert.ok(reasons.includes('application_language'));
  assert.equal((await query("select galaxy_operations.lead_recipient_available($1) as allowed",[user])).rows[0].allowed,false);
  await db.exec(`insert into storage.objects values('call-recordings','hand-audio','${user}');
    insert into lead_item_recordings values('${id(64)}','${item}','5550000001','${user}','hand-audio','{"application_language_observed":true}',now()-interval '5 days')`);
  await scan();
  assert.ok((await report()).cases.some(c=>c.reason==='application_language' && c.details.hand_recording_id===id(64)));
  assert.ok((await report()).cases.some(c=>c.reason==='new_agent_sample' && c.details.hand_recording_id===id(64)));
  await login(writer);
  await assert.rejects(query("select public.lead_item_add_recording($1,'hand-audio','{}')",[item]),/signed-in uploader/);
  await login(owner);
  await query("update galaxy_operations.lead_review_settings set enabled_at=now()-interval '14 days'");
  await scan();
  assert.equal((await report()).limited,true);
  assert.equal((await query("select active from dialer_agent_logins where user_id=$1",[user])).rows[0].active,false);
  assert.equal((await query("select allowed from galaxy_operations.dialer_access")).rows[0].allowed,false);
  await assert.rejects(query("insert into lead_phone_reveals(actor,phone10,item_id) values($1,'5559999999',$2)",[user,item]),/paused/);
  await query("insert into lead_phone_reveals(actor,phone10,item_id) values($1,'5550000001',$2)",[user,item]);
  await query("select public.owner_set_lead_review($1,false,'')",[user]);
  await scan();
  assert.equal((await report()).limited,false);
  assert.equal((await query("select active from dialer_agent_logins where user_id=$1",[user])).rows[0].active,true);
  await query("insert into deals(id,agent_id,contract_writer_agent_id,client_phone,carrier_id,policy_number,status,posted_at) values($1,$2,$2,'5550000001',$3,'POL','submitted',now()-interval '4 days')",[policy,writerAgent,carrier]);
  await scan();
  assert.ok((await report()).cases.some(c=>c.reason==='undisclosed_writer'));
  await query("insert into pipeline_flip_referrals(deal_id,referrer_agent_id,writer_agent_id) values($1,$2,$3)",[policy,agent,writerAgent]);
  await scan();
  row=await report(); assert.equal(row.returns,1); assert.equal(row.since_return,0);
  assert.deepEqual([...new Set(row.cases.map(c=>c.reason))],['new_agent_sample']);
  await query("select public.owner_review_lead_case($1,$2,$3)",[user,row.cases[0].reason,row.cases[0].key]);
  await scan();
  assert.equal((await report()).cases.length,3);
  await query("select public.owner_record_lead_economics($1,date_trunc('month',current_date-interval '1 month')::date,200,100,'Reconciled fixture')",[user]);
  assert.equal((await report()).roi_pct,-50);
  assert.equal((await query("select galaxy_operations.low_lead_conversion(200,1,300,18) as flag")).rows[0].flag,true);
  // Only mature leads acquired after release count toward a renewed cap.
  await db.exec(`
    insert into lead_phone_reveals select '${writer}',(5551000000+n)::text,'${item}',now()-interval '6 days' from generate_series(1,250) n;
    insert into deals(agent_id,contract_writer_agent_id,carrier_id,client_phone,posted_at,status)
      select '${writerAgent}','${writerAgent}','${carrier}',(5551000000+n)::text,now()-interval '4 days','submitted' from generate_series(1,25) n;
    update galaxy_operations.lead_review_limits set released_at=now()-interval '7 days' where released_at is not null;
  `);
  await scan();
  assert.equal((await report()).limit_reason,'High lead use with conversion below comparable agents');
  await db.exec(`insert into public.lead_bundle_grants(id,user_id) values('${id(61)}','${writer}');
    insert into public.fixture_raw_leads values('${id(62)}','${id(61)}','5551102222','Case','File','case@example.test')`);
  await login(writer);
  const listLead = async () => (await query("select * from public.my_lead_bundles()")).rows[0];
  const detail = async () => (await query("select public.my_lead_detail($1) as file,public.my_lead_source_history($1) as history",[id(62)])).rows[0];
  assert.equal((await listLead()).last_name,'F.'); assert.equal((await listLead()).email,null);
  assert.deepEqual(await detail(),{file:{detail:{}},history:[]});
  await query("insert into lead_phone_reveals(actor,phone10,item_id,grant_id) values($1,'5551102222',$2,$3)",[writer,id(62),id(61)]);
  assert.equal((await listLead()).email,'case@example.test'); assert.equal((await listLead()).attrs.contact_locked,false);
  assert.deepEqual((await detail()).history,[{policy:'fixture'}]);
  await login(user); assert.deepEqual(await detail(),{file:{detail:{}},history:[]});
  await login(writer);
  await query("update lead_bundle_grants set revoked_at=now() where id=$1",[id(61)]);
  assert.equal(await listLead(),undefined); assert.deepEqual(await detail(),{file:{detail:{}},history:[]});
  console.log("Cross-channel counting, rollout, holds, peer conversion, referral credit, carrier evidence, transcript sampling, privacy and reconciled ROI passed.");
} finally { await db.close(); }

// Runs after the coverage fixture, against the same real native submission,
// receipt and outbox functions. Every person and policy is synthetic.
import assert from "node:assert/strict";

export async function checkPartnerClaims({ db, read, definition, A, C, as, reset, query, scalar, call, payload, key, submit, counts, check }) {
  await reset();
  await db.exec(`
    alter table public.agents add column license_status text default 'licensed';
    alter table public.deals add column external_deal_id text;
    create publication supabase_realtime;
    create function public.pipeline_my_writer_ids() returns setof uuid language sql as $$
      select id from public.agents where user_id=auth.uid() and not is_deactivated and not is_inactive $$;
    create function public.fn_agent_is_suspended(uuid) returns boolean language sql as $$select false$$;
    create function public.fn_agent_is_roster_excluded(uuid) returns boolean language sql as $$select false$$;
    create function public.fn_agent_subagency(uuid) returns text language sql as $$select 'fixture'::text$$;
    create function public.fn_canonical_agent_id(uuid) returns uuid language sql as $$select coalesce(canonical_agent_id,id) from public.agents where id=$1$$;
    create function public.production_can_read_agent(uuid) returns boolean language sql as $$select $1 in(select public.pipeline_my_writer_ids())$$;
    create function public.can_complete_pending_policy(uuid) returns boolean language sql as $$select public.production_can_read_agent($1)$$;
  `);
  await db.exec(await read("20261127172638_deal_coverage_no_queue.sql"));
  await db.exec(await read("20261128155130_deal_coverage_followup.sql"));
  const legacy = await read("20261130204500_deal_comp_splits.sql");
  await db.exec(legacy.slice(0,legacy.indexOf("-- This view exposes only production facts")));
  await db.exec(await read("20261204015500_post_existing_shared_deal.sql"));
  const load = async (file, fn) => db.exec(definition(await read(file), fn));
  await load("20261124031500_carrier_book_truth.sql","fn_carrier_pn_key");
  await load("20261124031500_carrier_book_truth.sql","fn_carrier_name_key");
  await load("20261124140000_consumer_source_import.sql","consumer_phone10");
  await load("20261113000000_perf_bot.sql","fn_policy_number_grade");
  const guard = "20261202221000_protect_active_book.sql";
  await load(guard,"repost_policy_key");
  await load(guard,"guard_active_book_repost");
  // Repost lookup's external carrier inputs are out of scope here. Reject an
  // existing native number so the test fails if the second post tries an insert.
  await db.exec(`
    create function public.policy_repost_blocked(text,text,text,date,uuid) returns boolean language sql as $$
      select exists(select from public.deals where public.repost_policy_key(policy_number)=$2 and id is distinct from $5) $$;
    create trigger check_reposts before insert on public.deals for each row execute function public.guard_active_book_repost();
  `);
  const migration = await read("20261204041000_partner_claims_posted_deal.sql");
  await db.exec(migration);
  await db.exec(migration);
  await query("update public.carriers set name='Ethos' where id=$1",[C]);
  await query("update public.agents set license_status='unlicensed' where id=$1",[A.other]);

  const salePayload = (index, patch={}) => payload({
    policyNumber: `GLX-78640${index}`,clientFirstName:"Example",clientLastName:"Coverage",
    clientPhone:`20255509${String(index).padStart(2,"0")}`,clientDob:"1985-01-11",...patch
  });
  const details = async sale => (await query("select * from public.posted_deal_split($1)",[sale])).rows[0];
  const hint = (who,p) => call("deal_policy_split_hint",[who,C,p.policyNumber]);
  const confirm = (sale,writerPct,portal=false) => call("attach_posted_deal_partner",[sale,A.other,writerPct,portal]);
  const remove = sale => call("remove_partner_claim",[sale]);
  const claim = (p,k=key()) => submit(k,{...p,splitPartnerAgentId:A.agent,splitSharePercent:"45"},A.other);
  const scope = async (sale,who) => {
    // This is a private scope function. Evaluate as the database owner with the
    // participant's session identity, exactly as the public provider RPC does.
    await as(who); await db.exec("reset role");
    return (await query("select * from public.posted_ethos_review_scope($1)",[sale])).rows;
  };
  const base = salePayload(1);
  let sale, retryKey;
  const initial = await counts();
  await check("unlicensed active partner can post the existing number without a writer invitation",async()=>{
    await as("agent");
    assert((await query("select * from public.deal_split_partner_candidates($1,'Synthetic other')",[A.agent])).rows.some(a=>a.agent_id===A.other));
    sale=(await submit(key(),base)).dealId;
    assert(sale);
    const afterFirst=await counts();
    assert.equal(afterFirst.deals,initial.deals+1);
    assert(afterFirst.outbox>initial.outbox);
    await as("other");
    const corrected={...base,policyNumber:base.policyNumber.toLowerCase().replace("-"," "),clientPhone:"2025558888",clientDob:"1985-02-11",clientLastName:"Misspelled"};
    assert.equal(await hint(A.other,corrected),true);
    assert.equal(await hint(A.admin,corrected),false);
    retryKey=key();
    const receipt=await claim(corrected,retryKey);
    assert.deepEqual([receipt.status,receipt.dealId,receipt.partnerInitiated,receipt.sharePending],["shared_recorded",sale,true,true]);
    assert.equal((await claim(corrected,retryKey)).replayed,true);
    assert.equal((await claim(corrected)).sharePending,true);
    const pending=await details(sale);
    assert.equal(pending.viewer_role,"partner");
    assert.equal(pending.policy_number,null); assert.equal(pending.client_name,null);
    assert.equal(pending.writer_share_percent,null); assert.equal(Number(pending.partner_proposed_share_percent),45);
    assert.deepEqual(await scope(sale,"other"),[]);
    assert.deepEqual(await counts(),afterFirst);
  });
  await check("writer controls allocation, exact existing sale and saved retry receipts",async()=>{
    await as("other"); await assert.rejects(confirm(sale,55)); await assert.rejects(remove(sale));
    await as("otherManager"); assert.equal(await details(sale),undefined);
    await as("agent"); assert.equal((await details(sale)).viewer_role,"writer");
    assert.equal(await confirm(sale,55),sale); assert.equal(await confirm(sale,55),sale);
    await assert.rejects(confirm(sale,60)); await assert.rejects(remove(sale));
    await as("other"); const own=await details(sale);
    assert.equal(own.policy_number,base.policyNumber); assert.equal(Number(own.writer_share_percent),55);
    assert.equal((await claim(base,retryKey)).sharePending,false);
    assert.equal((await scope(sale,"other"))[0].can_write,true);
    await reset();
    assert.equal(await scalar("select round(d.annual_premium*s.posting_share_percent/100,2)::float as v from public.deals d join public.deal_comp_splits s on d.id=s.deal_id where d.id=$1",[sale]),660);
  });
  await check("wrong writer and existing different partner fail without a second sale",async()=>{
    await as("otherManager");
    await assert.rejects(submit(key(),{...base,splitPartnerAgentId:A.other},A.otherManager),/different agent than the one you selected/);
    await assert.rejects(submit(key(),{...base,splitPartnerAgentId:A.agent},A.otherManager),/already has a comp split/);
    await assert.rejects(submit(key(),base,A.otherManager),/belongs to an active agent|policy number already exists/);
  });
  await check("writer can remove an unconfirmed assist and stale retries cannot restore it",async()=>{
    const second=salePayload(2); await as("agent"); const sale2=(await submit(key(),second)).dealId;
    await as("other");const retry=key();await claim(second,retry);
    await as("agent");assert.equal(await remove(sale2),sale2);
    await as("other");await assert.rejects(claim(second,retry),/writer removed/);await assert.rejects(claim(second),/writer removed/);
    assert.equal(await details(sale2),undefined);
    await as("agent");assert.equal(await confirm(sale2,70),sale2);
    await as("other");assert.equal((await claim(second)).sharePending,false);
  });
  await check("writer-invited posting, number pending and ambiguous identity",async()=>{
    const third=salePayload(3,{policyNumber:"",policyNumberPending:true,clientDob:"1991-03-01"});
    await as("agent");const sale3=(await submit(key(),{...third,splitPartnerAgentId:A.other,splitSharePercent:"75",splitUsePartnerPortal:true})).dealId;
    await as("other");assert.equal((await details(sale3)).policy_number,null);
    const invited=await submit(key(),{...third,clientLastName:"Spelling"},A.other);
    assert.equal(invited.dealId,sale3);assert.equal(invited.partnerInitiated,false);
    await as("agent");const fourth=salePayload(5,{clientDob:"1988-11-03"});
    const invite=(await submit(key(),{...fourth,splitPartnerAgentId:A.other,splitUsePartnerPortal:true})).dealId;
    const portal=(await details(invite)).used_partner_portal;
    assert.equal(portal,true);
    assert.equal(await confirm(invite,75,portal),invite);assert.equal(await confirm(invite,75,portal),invite);
    const p=salePayload(4,{clientDob:"1987-02-01"});
    await submit(key(),p);
    await submit(key(),{...p,policyNumber:"GLX-98764322"});
    await as("other");
    await assert.rejects(claim({...p,policyNumber:"",policyNumberPending:true}),/More than one posted deal/);
    await as("agent");await assert.rejects(call("remove_partner_claim",[sale3]));
    await as("agent","anon");await assert.rejects(details(sale));await assert.rejects(hint(A.agent,base));
  });
}

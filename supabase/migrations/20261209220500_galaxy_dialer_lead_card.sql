-- MP-311 Galaxy call screen (owner, 2026-12-09): "Make sure they're able to see lead information very clearly ... if it
-- detects an objection or whether in the script it shows objections for that portion of the script."
--   galaxy_my_dialer_lead_card() : what we hold on the person the caller is on the line with right now, and how earlier
--                                  calls on that number ended. Answers only while the caller's own call is open.
--   sales_scripts objections      : tags tie each objection to the script step it comes up in (step:), to what an agent
--                                  types in their notes (heard:), and to an earlier call's result (past:).
-- Idempotent: safe to run again.

create index if not exists dialer_call_log_phone10
  on public.dialer_call_log ((right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 10)));

-- The phone number comes from the caller's own state row, which only the dialer server writes (galaxy_dialer_call_start),
-- so an agent cannot ask about a number they are not on the line with.
create or replace function public.galaxy_my_dialer_lead_card()
 returns jsonb
 language sql
 stable security definer
 set search_path to ''
as $function$
  with me as (
    select right(regexp_replace(coalesce(nullif(s.lead ->> 'phone_number', ''), s.lead ->> 'vendor_lead_code', ''), '\D', '', 'g'), 10) as phone10
    from public.dialer_agent_state s
    where s.dialer_user = (select l.dialer_user from public.dialer_agent_logins l where l.user_id = (select auth.uid()) and l.active)
      and s.status in ('incall', 'dead', 'dispo')
      and s.lead is not null
  ),
  ok as (select m.phone10 from me m where length(m.phone10) = 10),
  lead as (
    select r.address, r.city, r.state, r.zip, r.age, r.attrs ->> 'Date Of Birth' as date_of_birth, r.campaign as lead_type, r.first_seen_at
    from public.readymode_leads r, ok
    where r.phone10 = ok.phone10
    order by r.pulled_at desc nulls last
    limit 1
  ),
  hist as (
    select count(*)::int as calls,
           max(c.call_started_at) as last_at,
           (array_agg(c.disposition order by c.call_started_at desc nulls last) filter (where c.disposition is not null))[1] as last_result,
           max(c.call_started_at) filter (where c.disposition ilike 'do not call%') as dnc_at,
           max(c.call_started_at) filter (where c.disposition ilike 'completed sale%') as sold_at,
           coalesce(array_agg(distinct c.disposition) filter (where c.disposition ilike '%objection%'), '{}'::text[]) as objections
    from public.readymode_dialer_calls c, ok
    where c.lead_phone10 = ok.phone10
  ),
  ours as (
    select count(*)::int as calls,
           max(g.created_at) as last_at,
           (array_agg(g.status order by g.created_at desc) filter (where g.status is not null))[1] as last_result,
           max(g.created_at) filter (where g.status = 'DNC') as dnc_at,
           max(g.created_at) filter (where g.status = 'SALE') as sold_at
    from public.dialer_call_log g, ok
    where right(regexp_replace(coalesce(g.phone, ''), '\D', '', 'g'), 10) = ok.phone10
  )
  select jsonb_build_object(
    'phone10', ok.phone10,
    'lead', (select to_jsonb(lead) from lead),
    'history', (select to_jsonb(hist) from hist),
    'galaxy', (select to_jsonb(ours) from ours))
  from ok
$function$;
revoke all on function public.galaxy_my_dialer_lead_card() from public, anon;
grant execute on function public.galaxy_my_dialer_lead_card() to authenticated;
comment on function public.galaxy_my_dialer_lead_card() is 'MP-311 Galaxy call screen: lead file and call history for the number the caller is on the line with. Null when they are not on a call.';

-- Objections an agent hears before the close. Added once, by title; edit them in the script library like any other script.
insert into public.sales_scripts (title, category, body, tags, author_name, sort_order, is_active)
select v.title, 'objections', v.body, v.tags, 'Galaxy', v.sort_order, true
from (values
  ('Objection — I''m not interested', 10, array['objection', 'step:intro', 'heard:not interested', 'heard:no thanks', 'heard:no thank you']::text[],
$body$No problem, [Client Name], and I won't keep you. Most people say that before they know what this is, so let me give you the short version and you tell me if it's worth another minute.

I help families make sure a funeral and the final bills never land on their kids. That's all this is. Has anyone ever sat down with you and shown you what that would cost at your age?

IF THEY STILL SAY NO: "Fair enough. I appreciate your time. Take care." Then tap Not interested.$body$),
  ('Objection — I already have coverage', 20, array['objection', 'step:intro', 'step:needs', 'heard:already have', 'heard:already covered', 'heard:have coverage', 'heard:has coverage', 'heard:have insurance', 'heard:has insurance', 'heard:have a policy', 'heard:has a policy']::text[],
$body$Good. That tells me you take care of your family, and I'm not here to replace anything that's working.

Quick question so I don't waste your time: is that coverage through work, or is it a policy you own yourself? And is the price locked in, or does it go up as you get older?

IF IT'S THROUGH WORK, OR THE PRICE GOES UP: "That's the part most people find out late. Coverage through a job usually ends when the job does. Let me show you what a plan with a locked price looks like and you can put the two side by side."

IF IT'S THEIR OWN AND LOCKED IN: "Then you're in good shape. Is it enough to cover everything, or would the family still have to come up with some of it?"$body$),
  ('Objection — This is a bad time', 30, array['objection', 'step:intro', 'heard:bad time', 'heard:busy', 'heard:call later', 'heard:call me later', 'heard:call back later', 'heard:at work', 'heard:driving']::text[],
$body$I understand, I caught you in the middle of something. What's better for you, later today or tomorrow morning?

Get the day and the time, say it back to them, then tap Call back and set it.

IF THEY WON'T GIVE A TIME: "No problem. I'll try you one more time this week. If it's still not a good time, tell me and I'll take you off my list."$body$),
  ('Objection — How did you get my number?', 40, array['objection', 'step:intro', 'heard:my number', 'heard:who is this', 'heard:how did you get', 'heard:who are you']::text[],
$body$Fair question. My name is (Agent name) and I'm a licensed insurance agent with Galaxy Financial. Your name and number came to our office on a marketing list.

If you'd rather not hear from us, say the word and I'll take you off right now.

IF THEY WANT OFF: "Done. You won't get another call from us. Have a good day." Then tap Do not call. Never argue with this one.

IF THEY'RE FINE TO KEEP GOING: "I appreciate that. Here's why I called." Go back to the intro.$body$),
  ('Objection — Just send me something in the mail', 50, array['objection', 'step:intro', 'step:needs', 'step:carrier', 'heard:mail', 'heard:send me', 'heard:email me', 'heard:brochure', 'heard:in writing']::text[],
$body$I'd be glad to, and I want to send you something that's about you, not a flyer. The price depends on your age and your health, so a brochure can't tell you what you'd pay.

Give me a few quick questions and I can tell you if you qualify and what it would cost. If it's not a fit, I'll tell you that too. Fair enough?$body$),
  ('Objection — Why are you asking about my health?', 60, array['objection', 'step:medical', 'heard:health questions', 'heard:medical questions', 'heard:none of your business', 'heard:too personal', 'heard:private']::text[],
$body$Good question. The insurance company sets your price from your age and your health, so the more accurate I am here, the more accurate your price is. These are the same questions the company asks on its application. I only ask what they ask.

If an answer on the application is wrong, the company can turn it down, and I'm not going to let that happen to your family.$body$),
  ('Objection — Why do you need my Social?', 70, array['objection', 'step:social', 'past:social', 'heard:social', 'heard:ssn', 'heard:social security']::text[],
$body$I understand, and you should be careful with it. I'd be worried if you weren't.

The insurance company uses it for two things: to confirm you are who you say you are, and to check your medical and prescription history so they can decide without sending you to a doctor. It goes straight onto the company's application.

IF THEY STILL HESITATE: "Tell you what. Hang on to it for now. Let's finish everything else, and you can read it to me at the very end once you've seen it all."

Never type a Social into your notes.$body$),
  ('Objection — I don''t give bank information over the phone', 80, array['objection', 'step:bank', 'past:bank', 'heard:bank info', 'heard:bank information', 'heard:routing', 'heard:account number', 'heard:over the phone', 'heard:scam']::text[],
$body$Good. You shouldn't give it to just anybody, and I respect that.

Here's how this works: the insurance company drafts the premium itself, the same way a utility bill comes out. I never touch your money and I can't take a dime. The account goes on the company's application so the policy can start.

IF THEY WANT PROOF: "Write down my name and my license number, and the insurance company's phone number. You can call them before the first payment ever comes out."

IF THEY'D RATHER USE A CARD: check that the carrier takes one before you promise it.

Never type an account number into your notes.$body$),
  ('Objection — I don''t want to give out names', 130, array['objection', 'step:referral', 'heard:no names', 'heard:no referrals', 'heard:don''t know anyone', 'heard:dont know anyone']::text[],
$body$That's fine, no pressure at all. I only ask because most families I help have a brother, a sister or a friend nobody ever explained this to.

I won't call anyone without telling them you sent me. Is there one person you'd want to have this same protection?

IF NO: "No problem. If someone comes to mind, you have my number." Move on. Never push this one.$body$)
) as v(title, sort_order, tags, body)
where not exists (select 1 from public.sales_scripts s where s.title = v.title);

-- The three objections already in the library: tie them to their steps and to what agents type. Their words are unchanged.
update public.sales_scripts s
set tags = (select array_agg(distinct t order by t) from unnest(coalesce(s.tags, '{}'::text[]) || v.add) as t), updated_at = now()
from (values
  ('Objection — I need to talk to my spouse', array['step:beneficiar', 'step:carrier', 'step:bank', 'step:solidification', 'heard:spouse', 'heard:wife', 'heard:husband', 'heard:my kids', 'heard:my son', 'heard:my daughter']::text[]),
  ('Objection — I can''t afford it', array['step:carrier', 'step:bank', 'heard:afford', 'heard:expensive', 'heard:too much', 'heard:price', 'heard:budget', 'heard:fixed income', 'heard:money']::text[]),
  ('Objection — I need to think about it', array['step:carrier', 'step:bank', 'step:solidification', 'heard:think about', 'heard:think it over', 'heard:think on it', 'heard:not sure', 'heard:call me back']::text[])
) as v(title, add)
where s.title = v.title and s.category = 'objections' and not (coalesce(s.tags, '{}'::text[]) @> v.add);

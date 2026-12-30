-- applicant_faq: the status-page assistant's own answer set (Sam, 2026-12-08: "do all").
--
-- applicant-ask first read telegram_faq, but 17 of its 38 rows describe a funnel that no
-- longer runs: in the 60 days to 2026-12-08, 106 applications had 0 ICA payments, 0 seminar
-- registrations and 0 Telegram links. telegram_faq stays as is (telegram-webhook and the
-- Telegram admin page still read it); applicants get answers that match today's path:
-- apply -> XCEL course -> upload receipt -> state exam -> fingerprints -> license -> licensed
-- call -> contracting.
--
-- No row states a dollar amount or who pays for licensing: that is open with Sam (onboarding
-- audit N1, _shared/licensing-cost.ts whoPays = null). escalate = true rows answer AND hand
-- the question to recruiting staff.

create table if not exists public.applicant_faq (
  id uuid primary key default gen_random_uuid(),
  question text not null,
  answer text not null check (length(answer) between 20 and 1200),
  keywords text[] not null default '{}',
  escalate boolean not null default false,
  active boolean not null default true,
  sort integer not null default 0,
  updated_at timestamptz not null default now()
);
alter table public.applicant_faq enable row level security;
revoke all on public.applicant_faq from anon, authenticated;
drop policy if exists applicant_faq_admin_all on public.applicant_faq;
create policy applicant_faq_admin_all on public.applicant_faq
  for all to authenticated
  using (public.has_role(auth.uid(), 'admin'))
  with check (public.has_role(auth.uid(), 'admin'));
grant select, insert, update on public.applicant_faq to authenticated;

insert into public.applicant_faq (sort, question, keywords, escalate, answer)
select v.sort, v.question, v.keywords, v.escalate, v.answer
from (values
  (1, 'How long does getting licensed take?', array['licensing','licensed','weeks','timeline','fast','quickly'], false,
   'Most people finish in 3 to 6 weeks: pre-licensing course, state exam, fingerprints, then the state issues your license. The 3-week people study every day. Your pace is your call, and this page shows your next step the whole way.'),
  (2, 'Which pre-licensing course do I take?', array['course','xcel','prelicensing','pre-licensing','pre-license','class','enroll','study'], false,
   'Galaxy uses XCEL Solutions: https://partners.xcelsolutions.com/afe . Pick your state and the Life insurance pre-licensing course. Once you buy it, upload the receipt on this page so your recruiter sees you moving.'),
  (3, 'How much does licensing cost?', array['cost','costs','price','fee','fees','course','expensive','afford','reimburse','reimbursed'], true,
   'Course and exam fees depend on your state. We walk you through the costs before you buy anything, so a recruiter is getting your question now. You can also book a licensing call: https://galaxyfinancial.org/booking/licensing-call'),
  (4, 'How do I book my state exam?', array['exam','test','pearson','psi','prometric','testing','proctor'], false,
   'Finish the course first, then book your state life insurance exam with your state''s testing vendor (Pearson VUE, PSI or Prometric, depending on the state). Book it within 7 days of finishing and take practice tests until you score 80% or better. Mark it on this page once it''s booked.'),
  (5, 'How do fingerprints work?', array['fingerprint','fingerprints','fingerprinting','identogo','fieldprint','background'], false,
   'Most states require fingerprints for a background check, usually through IdentoGO or Fieldprint. You book online and walk in. Do it right after you pass the exam so your license does not stall waiting on it.'),
  (6, 'How do I apply for the license after I pass?', array['nipr','npn','issued','resident','department','pass','passed'], false,
   'After you pass, apply for your resident life license through NIPR (nipr.com) or your state insurance department website. When the state issues it, add your license number on this page and we move you to the licensed onboarding call.'),
  (7, 'What happens once I''m licensed?', array['licensed','contracting','contract','carrier','carriers','appointed','appointment','onboarding'], false,
   'Book your licensed onboarding call from this page. After that call we get you contracted with the carriers through our contracting hub, and once you are appointed you start writing. New agents are already getting paid; their results are on this page.'),
  (8, 'Do I need a license before I apply?', array['unlicensed','without','already','apply','applying'], false,
   'No. Most people apply unlicensed. We walk you through getting licensed step by step, and this page always shows your next move.'),
  (9, 'Can I do this part-time or remote?', array['part-time','parttime','part','remote','home','virtual','online','side','job','hours'], false,
   'Yes. The work is remote, and most people get licensed while keeping their current job, then ramp up once they start closing.'),
  (10, 'I failed the exam or I''m stuck on the course.', array['failed','fail','stuck','hard','retake','retest','struggling','difficult','confused'], true,
   'It happens to a lot of people who end up producing. Retake the practice tests on your weakest sections, then rebook; most states let you retest within days. A recruiter is getting your question so you are not doing this alone.'),
  (11, 'How do I talk to a real person?', array['human','person','someone','talk','recruiter','manager','speak','call'], true,
   'A recruiter is getting your question now and will reach out. The fastest way to talk live is to book a licensing call: https://galaxyfinancial.org/booking/licensing-call')
) as v(sort, question, keywords, escalate, answer)
where not exists (select 1 from public.applicant_faq f where f.question = v.question);

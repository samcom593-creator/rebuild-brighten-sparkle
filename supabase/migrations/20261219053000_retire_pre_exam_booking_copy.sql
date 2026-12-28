-- Replace the retired booking URLs in existing applicant and hired-unlicensed templates.
update public.next_step_stages
set email_body_template = regexp_replace(
      email_body_template,
      '<a[^>]+https://(galaxyfinancial[.]org/booking|calendly[.]com/apexfinancialempire)/licensing-questions[^>]*>[^<]*</a>',
      case when stage_key = 'started_prelicense'
        then '<a href="https://galaxyfinancial.org/status/{{application_id}}#ask">ask recruiting on your status page</a>'
        else '<a href="https://galaxyfinancial.org/get-licensed">open the licensing guide</a>' end,
      'gi'
    ),
    sms_template = regexp_replace(sms_template,
      'Book 10 min: https://[^[:space:]]+/licensing-questions[^[:space:]]*',
      'Open your status page for written help: https://galaxyfinancial.org/status/{{application_id}}#ask', 'gi'),
    telegram_template = regexp_replace(telegram_template,
      'Book 10 min: https://[^[:space:]]+/licensing-questions[^[:space:]]*',
      'Open your status page for written help: https://galaxyfinancial.org/status/{{application_id}}#ask', 'gi'),
    updated_at = now()
where stage_key in ('started_prelicense', 'hired_unlicensed', 'hired_unlicensed_catchup', 'hired_unlicensed_d4', 'hired_unlicensed_d10')
  and concat_ws(' ', email_body_template, sms_template, telegram_template) like '%licensing-questions%';

update public.applicant_faq
set answer = case sort
  when 1 then 'Your timeline depends on your state rules, study schedule and exam availability. Check the licensing guide and record your next milestone on this page.'
  when 3 then 'Course and exam fees depend on your state. A recruiter can help you confirm the costs before you enroll.'
  when 6 then 'Report your exam pass on this page and check your state insurance department for the remaining license requirements. Recruiting can help arrange a call after you pass or once your license is issued.'
  when 7 then 'Book your licensed candidate call from your status page. After hire, use the onboarding roadmap to submit your contracting profile, complete training and track carrier approval.'
  when 11 then 'Ask your question here. Recruiting handles questions the assistant cannot answer. If you passed the exam or your life license is issued, report it on your status page so recruiting can arrange a call.'
end, updated_at = now()
where sort in (1, 3, 6, 7, 11);

create or replace function public.fn_unlicensed_slack_digest()
returns text
language sql
security definer
set search_path to 'public'
as $$
  select concat_ws(chr(10),
    '*Your next licensing step*',
    'Work on your course, book your state exam after you finish, or record the exam result on your Galaxy status page.',
    'For written help, ask here or open the status page linked in your Galaxy email. Upload receipts and license information privately in Galaxy.'
  );
$$;

create or replace function public.fn_unlicensed_slack_push()
returns text
language sql
security definer
set search_path to 'public'
as $$
  select concat_ws(chr(10),
    '*Licensing check-in*',
    'Passed your exam or received your license? Update your Galaxy status page so recruiting can help arrange your next call.',
    'If you are stuck on a course or exam step, ask here or use written help on your status page.'
  );
$$;

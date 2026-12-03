-- New shareable links keep applicants on Galaxy. The embedded event is the same
-- Calendly event, so existing invitations, provider event IDs and history still work.
do $migration$
declare
  old_url text;
  new_url text;
  fn regprocedure;
  definition text;
begin
  for old_url, new_url in
    select 'https://calendly.com/apexfinancialempire/' || provider_slug,
           'https://galaxyfinancial.org/booking/' || public_slug
    from (values
      ('licensed-prospect-call-clone-1', 'manager-call'),
      ('licensed-prospect-call-clone', 'licensed-call'),
      ('apex-onboarding-call', 'onboarding-call'),
      ('licensing-call', 'licensing-call'),
      ('licensing-questions', 'licensing-questions'),
      ('1on1-call-clone', 'one-on-one')
    ) as events(provider_slug, public_slug) order by length(provider_slug) desc
  loop
    update public.system_settings set value = new_url, updated_at = now()
    where key in ('onboarding_call_scheduling_url', 'licensing_support_call_url') and value = old_url;

    update public.next_step_stages set
      next_action_url = replace(next_action_url, old_url, new_url),
      email_body_template = replace(email_body_template, old_url, new_url),
      sms_template = replace(sms_template, old_url, new_url),
      telegram_template = replace(telegram_template, old_url, new_url),
      candidate_message_template = replace(candidate_message_template, old_url, new_url),
      manager_alert_template = replace(manager_alert_template, old_url, new_url),
      updated_at = now()
    where strpos(concat_ws(' ', next_action_url, email_body_template, sms_template, telegram_template,
                               candidate_message_template, manager_alert_template), old_url) > 0;

    update public.license_milestone_templates set body = replace(body, old_url, new_url), updated_at = now()
    where strpos(body, old_url) > 0;
    update public.outreach_queue set html_body = replace(html_body, old_url, new_url),
                                    text_body = replace(text_body, old_url, new_url)
    where status = 'pending' and strpos(concat_ws(' ', html_body, text_body), old_url) > 0;

    -- Preserve signatures, grants, search paths, volatility and the deployment's
    -- latest version of each function. Replace only its old booking URL literal.
    foreach fn in array array[
      'public.fn_reissue_40d_html(text,text)'::regprocedure,
      'public.fn_reissue_40d_text(text,text)'::regprocedure,
      'public.fn_course_lane_questions_link(text)'::regprocedure,
      'public.apex_agent_onboarding_roadmap(uuid)'::regprocedure,
      'public.fn_unlicensed_slack_digest()'::regprocedure,
      'public.fn_recruit_license_handoff(uuid,uuid,boolean)'::regprocedure
    ] loop
      definition := pg_get_functiondef(fn);
      if strpos(definition, old_url) > 0 then
        execute replace(definition, old_url, new_url);
      end if;
    end loop;
  end loop;
end
$migration$;

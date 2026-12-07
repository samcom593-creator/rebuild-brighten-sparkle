-- Canonical DNC view used to exercise the bounded membership path on a clean test database.
create view public.v_leads_do_not_dial as
WITH lead AS (
         SELECT client_leads.id,
            client_leads.first_name,
            client_leads.last_name,
            client_leads.email,
            client_leads.dob,
            client_leads.state,
            client_leads.phone_digits,
            client_leads.lead_tier,
            "right"(regexp_replace(COALESCE(client_leads.phone_digits, ''::text), '[^0-9]'::text, ''::text, 'g'::text), 10) AS p,
            lower(btrim(COALESCE(client_leads.email, ''::text))) AS e,
            lower(btrim(COALESCE(client_leads.first_name, ''::text))) AS fn,
            lower(btrim(COALESCE(client_leads.last_name, ''::text))) AS ln
           FROM client_leads
        ), c_phone AS (
         SELECT DISTINCT "right"(regexp_replace(agentlink_clients.phone, '[^0-9]'::text, ''::text, 'g'::text), 10) AS p
           FROM agentlink_clients
          WHERE length(regexp_replace(COALESCE(agentlink_clients.phone, ''::text), '[^0-9]'::text, ''::text, 'g'::text)) >= 10
        ), c_email AS (
         SELECT DISTINCT lower(btrim(agentlink_clients.email)) AS e
           FROM agentlink_clients
          WHERE agentlink_clients.email ~~ '%@%'::text
        ), c_namedob AS (
         SELECT DISTINCT lower(btrim(agentlink_clients.first_name)) AS fn,
            lower(btrim(agentlink_clients.last_name)) AS ln,
            agentlink_clients.date_of_birth AS dob
           FROM agentlink_clients
          WHERE agentlink_clients.first_name IS NOT NULL AND agentlink_clients.last_name IS NOT NULL AND agentlink_clients.date_of_birth IS NOT NULL
        ), ag AS (
         SELECT pr.phone,
            pr.email
           FROM agents a
             JOIN profiles pr ON pr.id = a.profile_id OR pr.user_id = a.user_id
        ), a_phone AS (
         SELECT DISTINCT "right"(regexp_replace(ag.phone, '[^0-9]'::text, ''::text, 'g'::text), 10) AS p
           FROM ag
          WHERE length(regexp_replace(COALESCE(ag.phone, ''::text), '[^0-9]'::text, ''::text, 'g'::text)) >= 10
        ), a_email AS (
         SELECT DISTINCT lower(btrim(ag.email)) AS e
           FROM ag
          WHERE ag.email ~~ '%@%'::text
        ), p_phone AS (
         SELECT DISTINCT "right"(regexp_replace(applications.phone, '[^0-9]'::text, ''::text, 'g'::text), 10) AS p
           FROM applications
          WHERE length(regexp_replace(COALESCE(applications.phone, ''::text), '[^0-9]'::text, ''::text, 'g'::text)) >= 10
        ), p_email AS (
         SELECT DISTINCT lower(btrim(applications.email)) AS e
           FROM applications
          WHERE applications.email ~~ '%@%'::text
        ), bk AS (
         SELECT DISTINCT lower(btrim(agentlink_book.client_first_name)) AS fn,
            lower(btrim(agentlink_book.client_last_name)) AS ln
           FROM agentlink_book
          WHERE agentlink_book.client_first_name IS NOT NULL AND agentlink_book.client_last_name IS NOT NULL AND length(btrim(agentlink_book.client_first_name)) > 1 AND length(btrim(agentlink_book.client_last_name)) > 1
        ), bk_hits AS (
         SELECT bk.fn,
            bk.ln,
            count(*) AS lead_hits
           FROM lead
             JOIN bk ON lead.fn = bk.fn AND lead.ln = bk.ln
          WHERE lead.fn <> ''::text AND lead.ln <> ''::text
          GROUP BY bk.fn, bk.ln
        )
 SELECT l.id AS lead_id,
    l.first_name,
    l.last_name,
    l.phone_digits,
    l.email,
    l.state,
    l.lead_tier,
    (l.p IN ( SELECT c_phone.p
           FROM c_phone)) AS is_apex_client_phone,
    l.e <> ''::text AND (l.e IN ( SELECT c_email.e
           FROM c_email)) AS is_apex_client_email,
    cd.fn IS NOT NULL AS is_apex_client_name_dob,
    (l.p IN ( SELECT a_phone.p
           FROM a_phone)) AS is_apex_agent_phone,
    l.e <> ''::text AND (l.e IN ( SELECT a_email.e
           FROM a_email)) AS is_apex_agent_email,
    (l.p IN ( SELECT p_phone.p
           FROM p_phone)) AS is_apex_applicant_phone,
    l.e <> ''::text AND (l.e IN ( SELECT p_email.e
           FROM p_email)) AS is_apex_applicant_email,
    bh.fn IS NOT NULL AND bh.lead_hits = 1 AS is_book_name_unique,
    bh.fn IS NOT NULL AND bh.lead_hits > 1 AS is_book_name_ambiguous,
    bh.lead_hits AS book_name_collision_count,
        CASE
            WHEN (l.p IN ( SELECT c_phone.p
               FROM c_phone)) OR l.e <> ''::text AND (l.e IN ( SELECT c_email.e
               FROM c_email)) OR cd.fn IS NOT NULL THEN 'HARD_APEX_CLIENT'::text
            WHEN (l.p IN ( SELECT a_phone.p
               FROM a_phone)) OR l.e <> ''::text AND (l.e IN ( SELECT a_email.e
               FROM a_email)) THEN 'HARD_APEX_AGENT'::text
            WHEN (l.p IN ( SELECT p_phone.p
               FROM p_phone)) OR l.e <> ''::text AND (l.e IN ( SELECT p_email.e
               FROM p_email)) THEN 'HARD_APEX_APPLICANT'::text
            WHEN bh.fn IS NOT NULL AND bh.lead_hits = 1 THEN 'REVIEW_BOOK_NAME_UNIQUE'::text
            WHEN bh.fn IS NOT NULL THEN 'WEAK_BOOK_NAME_AMBIGUOUS'::text
            ELSE NULL::text
        END AS suppression_reason
   FROM lead l
     LEFT JOIN c_namedob cd ON cd.fn = l.fn AND cd.ln = l.ln AND cd.dob = l.dob AND l.dob IS NOT NULL AND l.fn <> ''::text
     LEFT JOIN bk_hits bh ON bh.fn = l.fn AND bh.ln = l.ln AND l.fn <> ''::text AND l.ln <> ''::text
  WHERE (l.p IN ( SELECT c_phone.p
           FROM c_phone)) OR l.e <> ''::text AND (l.e IN ( SELECT c_email.e
           FROM c_email)) OR cd.fn IS NOT NULL OR (l.p IN ( SELECT a_phone.p
           FROM a_phone)) OR l.e <> ''::text AND (l.e IN ( SELECT a_email.e
           FROM a_email)) OR (l.p IN ( SELECT p_phone.p
           FROM p_phone)) OR l.e <> ''::text AND (l.e IN ( SELECT p_email.e
           FROM p_email)) OR bh.fn IS NOT NULL;

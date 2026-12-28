-- Sam 2026-12-10: the client coverage link was the Ethos agent invite page
-- (agents.ethoslife.com/invite/e1c102). Clients get the client apply link instead,
-- the one Ethos records as applyLink on real applications. The campaign has never sent.
alter table public.ethos_consumer_campaigns drop constraint if exists ethos_consumer_campaigns_coverage_url_check;
update public.ethos_consumer_campaigns
   set coverage_url = 'https://app.ethoslife.com/partner/e1c102'
 where coverage_url = 'https://agents.ethoslife.com/invite/e1c102';
alter table public.ethos_consumer_campaigns
  add constraint ethos_consumer_campaigns_coverage_url_check
  check (coverage_url = 'https://app.ethoslife.com/partner/e1c102');

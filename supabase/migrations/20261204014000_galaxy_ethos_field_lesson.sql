-- Preserve lesson progress and answer indices while removing tool-specific setup from required training.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

update public.onboarding_modules
set title = 'Quoting and applying through Ethos',
    description = 'Confirm your appointment and product approval, create an Ethos quote, and follow the application through its next step.',
    learning_objectives = '["Confirm the carrier and products you may offer in the client’s state", "Create a quote and open or resume the right Ethos application", "Check the carrier status before updating the client"]'::jsonb,
    video_url = 'https://galaxyfinancial.org/media/agent-training/2026-12-02/quoting-ethos.mp4?v=20261203',
    poster_url = 'https://galaxyfinancial.org/media/agent-training/2026-12-02/quoting-ethos.jpg?v=20261203',
    duration_seconds = 62,
    transcript_segments = '[{"time": "0:00", "text": "Here’s the rule."}, {"time": "0:01", "text": "If Ethos is your only approved option, you sell only through Ethos."}, {"time": "0:04", "text": "Check your appointment and the products you can write in the client’s state."}, {"time": "0:06", "text": "If anything is pending or unclear, have your manager confirm it before you quote or take an application."}, {"time": "0:11", "text": "In Ethos, sign in to your appointed agent account and open Quote and application."}, {"time": "0:14", "text": "Select an available product and click Create quote."}, {"time": "0:16", "text": "Enter the client’s information and coverage amount, then review the illustrated payment."}, {"time": "0:20", "text": "Read the coverage and frequency back together."}, {"time": "0:21", "text": "If they want to complete it themselves, use Share website or the quote-sharing option from your account so the application stays connected to the right agent."}, {"time": "0:28", "text": "For an assisted application, choose Start application on the right product or continue from a quote."}, {"time": "0:31", "text": "For a client already in the system, open Customers and find their existing application."}, {"time": "0:35", "text": "Ask each question as presented and enter what the client tells you."}, {"time": "0:38", "text": "The client handles their own signature and any payment or activation steps requested by Ethos."}, {"time": "0:42", "text": "If the call drops, reopen the same customer and choose Resume Application."}, {"time": "0:45", "text": "This keeps one application history."}, {"time": "0:46", "text": "Back in Customers, open the application and read its actual status."}, {"time": "0:49", "text": "Look for an outstanding signature, payment step, or carrier request."}, {"time": "0:52", "text": "Record the next action in Galaxy."}, {"time": "0:53", "text": "A submitted application, an approval and an in-force policy are different milestones."}, {"time": "0:57", "text": "Before giving the client an update, check the carrier record again."}, {"time": "0:59", "text": "Now take the written application back into Galaxy."}]'::jsonb
where id = 'a8e10000-0000-4000-8000-000000000004';

update public.onboarding_questions as question
set question = revised.question,
    options = revised.options,
    explanation = revised.explanation
from (values
  ('a8e14000-0000-4000-8000-000000000001'::uuid, 'Ethos is your only approved option. What can you offer this client?', '["Any carrier visible in a quoting tool", "Only Ethos products you are approved to sell in the client’s state", "Every carrier your manager is appointed with", "Any product that matches the client’s budget"]'::jsonb, 'Verify the carrier, product and state. Ask your manager if an approval is unclear.'),
  ('a8e14000-0000-4000-8000-000000000002'::uuid, 'An Ethos call drops halfway through an application. What do you do?', '["Reopen the customer and resume the same application", "Start a second application", "Mark the policy as in force", "Move the client to another carrier"]'::jsonb, 'Resume the existing application to keep one customer history.'),
  ('a8e14000-0000-4000-8000-000000000003'::uuid, 'Before giving a client an update, where do you check what happens next?', '["The original quote amount", "The current application status and outstanding steps in Ethos", "The number of completed calls in ReadyMode", "The date of the next team meeting"]'::jsonb, 'In Customers, read the application status and any signature, payment or carrier request.')
) as revised(id, question, options, explanation)
where question.id = revised.id and question.module_id = 'a8e10000-0000-4000-8000-000000000004';

commit;

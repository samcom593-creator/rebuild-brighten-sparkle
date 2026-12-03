import datetime as dt
import json
import sqlite3
import unittest
from unittest.mock import patch
import award_appreciation as app


class AppreciationTests(unittest.TestCase):
    def test_calendar(self):
        self.assertEqual(list(app.periods(dt.date(2027,1,31))), ["daily","weekly","monthly"])
        self.assertEqual(list(app.periods(dt.date(2026,12,2))), ["daily"])
        self.assertEqual(list(app.periods(dt.date(2028,2,29))), ["daily","monthly"])

    def test_one_personal_email_with_exact_amount_and_weekly_feature(self):
        member="95759777-1432-4210-8e9b-f174d79685a2"
        card={"name":"Ari Jones","kind":"producer","honor":"Top Producer of the Week",
              "leader":True,"ap":8077.08,"deals":5,"producerId":member}
        edition={"period":"weekly","day":"2026-12-06","startDay":"2026-11-30"}
        with patch.object(app,"secret",return_value="https://example.invalid"):
            body=app.mail_content(edition,[card],"verified@example.org")
            self.assertIn("$8,077.08",body["text"])
            self.assertIn("5 deals",body["text"])
            self.assertIn("CEO & Founder, Galaxy Financial",body["text"])
            self.assertIn("Galaxy Monday Overview",body["text"])
            self.assertIn("Nov 30 – Dec 6, 2026",body["subject"])
            card["leader"]=False
            self.assertNotIn("Monday Overview",app.mail_content(edition,[card],"verified@example.org")["text"])

    def test_retry_reuses_accepted_payload_and_skips_completed_receipt(self):
        db=sqlite3.connect(":memory:")
        db.execute("create table mail(identity text primary key,state text,address text,attempted real,body text,provider text)")
        agent="95759777-1432-4210-8e9b-f174d79685a2"
        edition={"period":"daily","day":"2026-12-02"}
        group=[{"producerId":agent}]
        dest={"status":"eligible","email":"ari@galaxyfinancial.org"}
        with patch.object(app,"mail_content",return_value={"to":[dest["email"]]}), patch.object(app,"attachments",return_value=[]), patch.object(app,"secret",return_value="unused"), patch.object(app.time,"sleep"), patch.object(app,"request_bytes",side_effect=[TimeoutError(),json.dumps({"id":agent}).encode()]) as post:
            with self.assertRaises(TimeoutError):app.send_one(db,edition,group,dest)
            app.send_one(db,edition,group,dest)
            app.send_one(db,edition,group,dest)
            self.assertEqual(post.call_count,2)
            self.assertEqual(post.call_args_list[0],post.call_args_list[1])
            self.assertEqual(db.execute("select state,provider from mail").fetchone(),("sent",agent))


if __name__ == "__main__":
    unittest.main()

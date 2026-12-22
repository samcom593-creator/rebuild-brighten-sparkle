import { expect, it } from "vitest";
import { comparePolicies } from "@/components/leads/PolicyOrder";
it("sorts numeric premiums across formatted and missing amounts",()=>{
  expect([null,"$90","$1,005.00",120,""].sort((a,b)=>comparePolicies("premium",a,b))).toEqual(["$1,005.00",120,"$90",null,""]);
});
it("puts undated policies last in both directions",()=>{
  const dates = [null,"2025-12-20","01/02/2026"];
  expect([...dates].sort((a,b)=>comparePolicies("new",a,b))).toEqual([dates[2],dates[1],null]);
  expect([...dates].sort((a,b)=>comparePolicies("old",a,b))).toEqual([dates[1],dates[2],null]);
});

import { samePolicyClient } from "@/lib/policyIdentity";
it("accepts the carrier's last initial but rejects different names or missing identities",()=>{
  expect(samePolicyClient("Alex B.","Alex","Brown")).toBe(true);
  expect(samePolicyClient("Alex Black","Alex","Brown")).toBe(false);
  expect(samePolicyClient("Alex B","Max","Brown")).toBe(false);
  expect(samePolicyClient(null,"Alex","Brown")).toBe(false);
});
